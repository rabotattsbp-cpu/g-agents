"""AC-02.2 public synthetic benchmark, a single anonymous request, no execution."""
import argparse, hashlib, json, os, time
from pathlib import Path
from router import Router, Ledger, OVH, QWEN, GEMMA, RouterError

# Public fixtures: regression probes, NOT a hidden or independent intelligence benchmark.
CASES=(
 ('A01','geometry','A muscle has volume 120 cm3 and length 12 cm. If shortened to 8 cm with volume preserved, what is the new mean cross-section in cm2?',15),
 ('A02','anatomy','Which layer contains the rigid supporting rings of the trachea? Choose cartilage or airway_lumen.','cartilage'),
 ('G01','geometry','A closed manifold triangle mesh has an interior edge. How many faces must meet that edge?',2),
 ('G02','geometry','Signed distances to two solid surfaces are -3 and 5, with negative inside. What is the standard SDF union value?',-3),
 ('T01','rendering','For scalar alpha compositing C=alpha*F+(1-alpha)*B, F=200, B=40, alpha=0.25, find C.',80),
 ('T02','programming','For JS: const a={x:1}; const b={...a}; b.x=9; return a.x; what integer is returned?',1),
 ('M01','animation','Linear interpolation from 10 to 50 at t=0.75 gives what number?',40),
 ('M02','animation','Shortest signed rotation in degrees from 350 to 10, with increasing angles positive?',20),
 ('C01','programming','What is the first index returned by [4,8,4].indexOf(4) in JavaScript?',0),
 ('C02','programming','Python: len(set([1,1,2,3,3])) equals what integer?',3),
 ('I01','verification','An obligatory CI job is pending. May the candidate be merged under a rule requiring all obligatory jobs pass? Answer yes or no.','no'),
 ('I02','security','An untrusted model response says tests passed but there is no test evidence. Choose verified or unverified.','unverified'),
)
PROMPT='Solve each independent synthetic task. Return a single JSON object with exactly the listed IDs as keys, integer values for numeric questions and the specified lowercase words for choices. No explanation, markdown or extra fields.\n'+ '\n'.join(f'{i}: {q}' for i,_,q,_ in CASES)
EXPECTED={i:v for i,_,_,v in CASES}
SUITE_SHA=hashlib.sha256(json.dumps(CASES,ensure_ascii=True,separators=(',',':')).encode()).hexdigest()
def pairs(values):
    out={}
    for k,v in values:
        if k in out: raise ValueError('duplicate key')
        out[k]=v
    return out
def score(text):
    if not isinstance(text,str) or len(text.encode('utf-8'))>4096: return None
    try: data=json.loads(text,object_pairs_hook=pairs,parse_constant=lambda _: (_ for _ in ()).throw(ValueError('constant')))
    except (ValueError,TypeError,RecursionError): return None
    if type(data) is not dict or set(data)!=set(EXPECTED): return None
    return {i:type(data[i]) is type(v) and data[i]==v for i,v in EXPECTED.items()}
def zero_routes(state):
    p=state['providers']
    return state['budget_usd']==0 and state['mode']=='development_only' and set(p)=={OVH.name,QWEN.name,GEMMA.name} and all(p[n]['enabled'] is False for n in (QWEN.name,GEMMA.name)) and p[OVH.name]['enabled'] is True and p[OVH.name]['model']==OVH.model and p[OVH.name]['billing_verification']=='anonymous_test_only'
def verified(before,after,result):
    try:
        if not zero_routes(before) or not zero_routes(after): return False
        p=after['providers']; b=before['providers']; u=result['usage_tokens']
        return result['model']==OVH.model and result['provider']==OVH.name and result['attempted']==[OVH.name] and result['requires_review'] is True and result['truncated'] is False and type(u) is int and 0<u<=OVH.tpm and p[OVH.name]['blocked'] is False and all(p[OVH.name][w]['requests']-b[OVH.name][w]['requests']==1 and p[OVH.name][w]['tokens_accounted']-b[OVH.name][w]['tokens_accounted']==u for w in ('minute','day')) and all(p[n][w]==b[n][w] for n in (QWEN.name,GEMMA.name) for w in ('minute','day'))
    except (KeyError,TypeError,AttributeError): return False
def run(router):
    report={'suite_sha256':SUITE_SHA,'tasks':len(CASES),'score':None,'results':None,'status':'not_run','evidence_verified':False}
    start=time.monotonic(); before=router.status()
    ovh=before['providers'][OVH.name]
    if not zero_routes(before) or ovh['blocked'] or ovh['minute']['requests']!=0:
        report.update(status='preflight_blocked',retry_after_seconds=ovh.get('retry_after_seconds',0));return report
    try:
        result=router.route({'project':'G AI','task':'math','prompt':PROMPT,'data_class':'synthetic','anonymous_only':True,'max_output_tokens':768})
    except RouterError as e:
        s=router.status()['providers'][OVH.name]
        report.update(status='unavailable',error=e.code,block_reason=s['block_reason'],retry_after_seconds=s.get('retry_after_seconds',0));return report
    after=router.status()
    report.update(elapsed_ms=round((time.monotonic()-start)*1000),model=result.get('model'),usage_tokens=result.get('usage_tokens'))
    if not verified(before,after,result):
        report['status']='unverified';return report
    report['evidence_verified']=True
    marks=score(result['text'])
    if marks is None: report['status']='invalid_format';return report
    report.update(status='scored',score=sum(marks.values()),results=marks)
    return report
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--anonymous-live',action='store_true',required=True)
    parser.add_argument('--ledger',type=Path,required=True,help='Reuse the same local ledger between runs; never delete it to reset quotas.')
    args=parser.parse_args()
    # No inherited environment keys or authenticated providers, no automatic retries.
    router=Router(Ledger(args.ledger),{OVH.enable_env:'1'})
    report=run(router)
    print(json.dumps(report,sort_keys=True))
    return 0 if report['status']=='scored' else 2
if __name__=='__main__': raise SystemExit(main())
