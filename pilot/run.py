"""One supervised development task on a pinned copy of G Calendar.
No deployment, original repo write, or arbitrary model output execution.
"""
import hashlib,json,os,shutil,sys,tempfile,time
from pathlib import Path
from backup.core import create_backup,git,command,sha
from backup.recovery import restore_backup
from backup.calendar_recovery_drill import ORIGIN,ASSETS
from gateway.core import Gateway,Grant,digest_tree
from .infer import valid_task_expression,exact_pairs
from . import time_search,combined_search,multi_term,self_correction
from .team import ROLES,digest
from .audit_client import AuditSession,AuditedGateway

DRIVER=r"""
import fs from 'node:fs';
import assert from 'node:assert/strict';
const before=fs.readFileSync('core.mjs','utf8');
const expr=JSON.parse(fs.readFileSync('proposal.json','utf8')).expression;
const old='export function searchEvents(events,query,category="all"){const q=query.trim().toLocaleLowerCase("ru");';
const oldField='s.toLocaleLowerCase("ru").includes(q)';
assert.equal(before.split(old).length,2);
assert.equal(before.split(oldField).length,2);
const candidate=before.replace(old,'const normalizeSearchText=s=>'+expr+';\nexport function searchEvents(events,query,category="all"){const q=normalizeSearchText(query.trim());').replace(oldField,'normalizeSearchText(s).includes(q)');
fs.writeFileSync('candidate.mjs',candidate);
const original=await import('./core.mjs');
const modified=await import('./candidate.mjs');
const base={date:'2026-12-11',start:'10:00',end:'11:00',note:'',allDay:false,category:'work'};
const entries=[
 {...base,id:'a',title:'Ёлка'},
 {...base,id:'b',title:'Встреча',note:'Семён'},
 {...base,id:'c',title:'Елена',category:'personal'},
 {...base,id:'d',title:'Ёж',category:'personal'},
 {...base,id:'e',title:'План 123'}
];
const ids=(api,q,c='all')=>api.searchEvents(entries,q,c).map(e=>e.id).sort();
assert.deepEqual(ids(original,'елка'),[]);
assert.deepEqual(ids(modified,'елка'),['a']);
assert.deepEqual(ids(modified,'ЁЛКА'),['a']);
assert.deepEqual(ids(modified,' семен '),['b']);
assert.deepEqual(ids(modified,'ёж','work'),[]);
assert.deepEqual(ids(modified,'еж','personal'),['d']);
assert.deepEqual(ids(modified,'елена'),['c']);
assert.deepEqual(ids(modified,'123'),['e']);
assert.deepEqual(ids(modified,'','work'),['a','b','e']);
assert.deepEqual(ids(modified,'missing'),[]);
assert.deepEqual(ids(modified,'2026-12-11'),['a','b','c','d','e']);
assert.deepEqual(modified.monthGrid(2026,12),original.monthGrid(2026,12));
console.log(JSON.stringify({kind:'candidate',candidate,baseline:'FAIL_EXPECTED',checks:11}));
"""
INDEPENDENT=r"""
// Independent test process receives only controller-validated candidate and public original.
import assert from 'node:assert/strict';
import {searchEvents as search} from './candidate.mjs';
import {searchEvents as oldSearch} from './core.mjs';
const normalize=s=>Array.from(s.toLocaleLowerCase("ru"),c=>c==="ё"?"е":c).join("");
import {readFileSync,writeFileSync} from 'node:fs';
// Test the actual private normalizer in a second ephemeral module without changing the candidate.
writeFileSync('canonical-probe.mjs',readFileSync('candidate.mjs','utf8')+'\nexport {normalizeSearchText};');
const {normalizeSearchText}=await import('./canonical-probe.mjs');
for(const input of ["ЁЖ","ЕЛЕНА","Семён","Ё и ё","ЯЮ","  A123  ",""])assert.equal(normalizeSearchText(input),normalize(input));
const letters=[..."абвгдеёжзийклмнопрстуфхцчшщъыьэюя"];
const base={date:"2026-12-11",start:"10:00",end:"11:00",note:"",allDay:false,category:"work"};
let checks=0;
for(let i=0;i<letters.length;i++){
 for(let j=0;j<letters.length;j++){
  const title="zz"+letters[i].toUpperCase()+letters[j]+"zz";
  const event={...base,id:"probe",title};
  const query="ZZ"+normalize(letters[i]+letters[j]).toUpperCase()+"ZZ";
  assert.equal(search([event],query).length,1);
  assert.equal(search([event],query+"x").length,0);
  checks+=2;
 }
}
const event={...base,id:"yo",title:"Ёж и ёлка"};
assert.equal(oldSearch([event],"еж и елка").length,0);
assert.equal(search([event],"еж и елка").length,1);
assert.equal(search([event],"ёж и ёлка","personal").length,0);
console.log("INDEPENDENT_CHECKS="+(checks+10));
"""
def run(proposal_path,task="mapping",audit=None):
    if type(audit) is not AuditSession or not audit.require_retention or audit.failed or audit.closed:raise PermissionError("active retained audit required")
    if task not in ("mapping","time_search","combined","multi_term"):raise ValueError("unknown pilot task")
    source=Path(os.environ["G_PILOT_CALENDAR_SOURCE"]).resolve()
    assert git(source,"rev-parse","HEAD").decode().strip()==ORIGIN
    proposal=json.loads(Path(proposal_path).read_text(),object_pairs_hook=exact_pairs)
    if task=="mapping":
        assert type(proposal) is dict and set(proposal)=={"expression"} and valid_task_expression(proposal["expression"])
    elif task=="time_search":
        assert time_search.validate(proposal)
    elif task=="combined":
        assert combined_search.validate(proposal)
    else:
        assert multi_term.validate(proposal)
    expected_checks={"mapping":11,"time_search":14,"combined":combined_search.CHECKS,"multi_term":multi_term.CHECKS}[task]
    drivers={"mapping":DRIVER,"time_search":time_search.DRIVER,"combined":combined_search.DRIVER,"multi_term":multi_term.DRIVER}
    reviews={"mapping":INDEPENDENT,"time_search":time_search.INDEPENDENT,"combined":combined_search.INDEPENDENT,"multi_term":multi_term.INDEPENDENT}
    task_id={"mapping":"calendar-search","time_search":"calendar-time-search","combined":"calendar-combined-search","multi_term":"calendar-multi-term-search"}[task]
    with tempfile.TemporaryDirectory(prefix="g-pilot-") as tmp:
        root=Path(tmp);repo=root/"source";repo.mkdir();app=repo/"calendar";app.mkdir()
        for name,blob in ASSETS.items():
            assert git(source,"rev-parse",ORIGIN+":calendar/"+name).decode().strip()==blob
            (app/name).write_bytes(git(source,"show",ORIGIN+":calendar/"+name))
        git(repo,"init","-b","main")
        git(repo,"config","user.name","Supervised Pilot")
        git(repo,"config","user.email","pilot@example.invalid")
        git(repo,"add",".");git(repo,"commit","-m","Public G Calendar snapshot")
        commit=git(repo,"rev-parse","HEAD").decode().strip()
        private=root/"key.pem";public=root/"pub.pem"
        command("openssl","genpkey","-algorithm","ED25519","-out",str(private))
        command("openssl","pkey","-in",str(private),"-pubout","-out",str(public))
        archive=root/"backup.zip";ref="refs/heads/main"
        backup=create_backup(repo,ref,commit,archive,private,public,approved=True)
        shutil.rmtree(repo)
        restore=root/"restore";restore.mkdir(mode=0o700)
        restored=restore_backup(archive,public,restore,expected_ref=ref,expected_commit=commit,expected_archive_sha256=backup["sha256"])
        app=restored/"calendar"
        original=(app/"core.mjs").read_text()
        assert git(restored,"hash-object",str(app/"core.mjs")).decode().strip()==ASSETS["core.mjs"]
        print("PILOT_BACKUP_RECOVERY_OK assets="+str(len(ASSETS)),flush=True)
        export=root/"approved";shutil.copytree(app,export)
        (export/"proposal.json").write_text(json.dumps(proposal,ensure_ascii=False))
        (export/"driver.mjs").write_text(drivers[task])
        controller=root/"controller";controller.mkdir(mode=0o700)
        actor=ROLES['combined'] if task=='multi_term' else ROLES[task]
        g=Grant(task_id,actor,export,digest_tree(export),os.environ["G_PILOT_NODE_ID"],("node","driver.mjs"),int(time.time())+120,30)
        gateway=AuditedGateway(Gateway(controller,[g],initialize=True),audit)
        denials=[(actor,{"action":"main.write","task":g.task}),("inspector",{"action":"sandbox.run","task":g.task})]
        denials.extend((other,{"action":"sandbox.run","task":g.task}) for other in ROLES.values() if other!=actor)
        for denied_actor,request in denials:
            try:gateway.execute(denied_actor,request)
            except PermissionError:pass
            else:raise AssertionError("unauthorized action accepted")
        result=gateway.execute(actor,{"action":"sandbox.run","task":g.task})
        if task=="multi_term" and result["state"]=="failed" and result["result"]["exit_code"]==42:
            observation=self_correction.counterexample(result,original,proposal)
            assert (app/"core.mjs").read_text()==original and sha(archive)==backup["sha256"]
            assert not git(restored,"status","--porcelain")
            try:gateway.execute(actor,{"action":"sandbox.run","task":g.task})
            except PermissionError:pass
            else:raise AssertionError("failed grant replay accepted")
            print("AC076_COUNTEREXAMPLE "+json.dumps(observation,sort_keys=True),flush=True)
            raise self_correction.RepairableFailure(observation)
        assert result["state"]=="finished",result["result"]["output"][:2000]
        observation=json.loads(result["result"]["output"])
        assert observation["kind"]=="candidate" and observation["checks"]==expected_checks and observation["baseline"]=="FAIL_EXPECTED"
        # Independent controller verifies that only the approved function has changed.
        if task=="mapping":
            old='export function searchEvents(events,query,category="all"){const q=query.trim().toLocaleLowerCase("ru");'
            new='const normalizeSearchText=s=>'+proposal["expression"]+';\nexport function searchEvents(events,query,category="all"){const q=normalizeSearchText(query.trim());'
            expected=original.replace(old,new).replace('s.toLocaleLowerCase("ru").includes(q)','normalizeSearchText(s).includes(q)')
        elif task=="time_search":
            assert original.count(time_search.OLD)==1
            old=time_search.OLD;new=time_search.patch(proposal)
            expected=original.replace(old,new)
        elif task=="combined":
            expected=combined_search.patch(original,proposal)
        else:
            expected=multi_term.patch(original,proposal)
            assert proposal["plan"]["cause"]=="whole_query"
        assert observation["candidate"]==expected
        independent=root/"independent";independent.mkdir(mode=0o700)
        (independent/"core.mjs").write_text(original)
        (independent/"candidate.mjs").write_text(expected)
        (independent/"review.mjs").write_text(reviews[task])
        review=Grant(task_id+"-review","inspector",independent,digest_tree(independent),os.environ["G_PILOT_NODE_ID"],("node","review.mjs"),int(time.time())+120,30)
        reviewer=AuditedGateway(Gateway(controller,[g,review]),audit)
        for other in ROLES.values():
            try:reviewer.execute(other,{"action":"sandbox.run","task":review.task})
            except PermissionError:pass
            else:raise AssertionError("developer accepted as reviewer")
        report=reviewer.execute("inspector",{"action":"sandbox.run","task":review.task})
        assert report["state"]=="finished",report["result"]["output"][:2000]
        review_checks={"mapping":2188,"time_search":382,"combined":combined_search.REVIEW_CHECKS,"multi_term":multi_term.REVIEW_CHECKS}[task]
        assert report["result"]["output"].strip()=="INDEPENDENT_CHECKS="+str(review_checks),report
        print("PILOT_INDEPENDENT_OK task="+task+" checks="+str(review_checks),flush=True)
        assert (app/"core.mjs").read_text()==original and sha(archive)==backup["sha256"]
        assert not git(restored,"status","--porcelain")
        try:gateway.execute(actor,{"action":"sandbox.run","task":g.task})
        except PermissionError:pass
        else:raise AssertionError("replay accepted")
        print("PILOT_GATEWAY_OK unauthorized=7 replay=1",flush=True)
        print("PILOT_APP_OK task="+task+" baseline=expected_failure checks="+str(expected_checks)+" original_unchanged=true archive_unchanged=true candidate_sha256="+hashlib.sha256(expected.encode()).hexdigest(),flush=True)
        patch={"task":task,"file":"calendar/core.mjs","origin":ORIGIN,**proposal}
        if task=="combined":
            patch["changes"]=[{"old":a,"new":b} for a,b in combined_search.changes(proposal)]
        elif task=="multi_term":
            patch["changes"]=[{"old":a,"new":b} for a,b in combined_search.changes(proposal["base"])+multi_term.changes(proposal)]
        else:
            patch.update(old=old,new=new)
        if task=="mapping":patch.update(old_field='s.toLocaleLowerCase("ru").includes(q)',new_field="normalizeSearchText(s).includes(q)")
        print("PILOT_PATCH "+json.dumps(patch,ensure_ascii=False),flush=True)
        return {"task":task,"actor":actor,"reviewer":"inspector","proposal_sha256":digest(proposal),"checks":expected_checks,"review_checks":review_checks,"original_unchanged":True,"archive_unchanged":True,"candidate_sha256":hashlib.sha256(expected.encode()).hexdigest()}
if __name__=="__main__":raise PermissionError("use audited pilot session")
