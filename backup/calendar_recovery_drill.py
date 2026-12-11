"""Recovery drill using exactly the reviewed public G Calendar 0.6.0+1 assets.
Only synthetic data; no real user data, original history, or private credentials.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import urllib.request
from .core import create_backup, git, command, require
from .recovery import restore_backup

ORIGIN="c29c444caca815112b9a87504a1c8e2bcdd7e0e8"
ASSETS={
 "index.html":"f456a8c4e496d2bb027bff1d1de53c866ec9c08f",
 "sw.js":"b32aa2d9ab9253673b7dd9b520330cf5152a7818",
 "core.mjs":"9df5b53af7ce13c54805a233aeeb2078e76e51eb",
 "storage.mjs":"472f078afea8773e680a6c83b8d45c25ef7e14bb",
 "backup.mjs":"3f569edf2e38b81a761bd25e19afef1cd0510134",
 "app.mjs":"0a0f24a64b3a2e8d38cb07a4b88a31ff96f7c2e4",
 "update.mjs":"a2ffe4da544a9ded0c12b1d63bd3ba113f087de4",
 "manifest.webmanifest":"65ecd44dac707e685b2e4e4f4f76d43f82b78a9a",
 "ui.mjs":"3cdbe4bc5611f835991b4cd606d9ad05022bd33c",
 "style.css":"83ea5022951df6a7a9d79242134b214eec34dde2",
 "icon.svg":"c6648469aaff5dd0bab5ea72ed6814c04cd72bbb",
}
EXPORT="""import {makeBackup} from './backup.mjs';
import {writeFileSync} from 'node:fs';
const events=[{id:'synthetic-1',title:'Recovery exercise',date:'2026-12-11',start:'10:00',end:'11:00',note:'synthetic only',allDay:false,category:'work'},{id:'synthetic-2',title:'Recurring exercise',date:'2026-12-11',allDay:true,note:'',category:'general',repeat:'daily',repeatUntil:'2026-12-13'}];
writeFileSync(process.argv[2],makeBackup(events,new Date('2026-12-11T00:00:00Z')));
"""
IMPORT="""import assert from 'node:assert/strict';
import {readBackup,mergeBackup} from './backup.mjs';
import {eventsFor,monthGrid} from './core.mjs';
import {readFileSync} from 'node:fs';
const events=readBackup(readFileSync(process.argv[2],'utf8'));
assert.equal(events.length,2);
assert.equal(events[0].title,'Recovery exercise');
assert.equal(events[0].start,'10:00');
assert.equal(events[0].end,'11:00');
assert.equal(events[1].repeat,'daily');
assert.equal(eventsFor(events,'2026-12-12').length,1);
assert.equal(eventsFor(events,'2026-12-14').length,0);
assert.deepEqual(mergeBackup([],events),events);
assert.equal(monthGrid(2026,12).length,42);
assert.throws(()=>readBackup('{}'));
console.log('RECOVERY_DATA_OK: 2 synthetic events, recurrence and invalid-import rejection');
"""
def run():
    source=Path(os.environ["G_RECOVERY_CALENDAR_SOURCE"]).resolve()
    require(git(source,"rev-parse","HEAD").decode().strip()==ORIGIN,"wrong public app origin")
    with tempfile.TemporaryDirectory(prefix="calendar-recovery-") as tmp:
        root=Path(tmp);repo=root/"source";repo.mkdir();app=repo/"calendar";app.mkdir()
        for name,blob in ASSETS.items():
            require(git(source,"rev-parse",ORIGIN+":calendar/"+name).decode().strip()==blob,"origin blob mismatch")
            (app/name).write_bytes(git(source,"show",ORIGIN+":calendar/"+name))
        git(repo,"init","-b","main")
        git(repo,"config","user.name","Recovery Test")
        git(repo,"config","user.email","test@example.invalid")
        git(repo,"add",".");git(repo,"commit","-m","Reviewed public app snapshot "+ORIGIN)
        commit=git(repo,"rev-parse","HEAD").decode().strip()
        private=root/"key.pem";public=root/"pub.pem"
        command("openssl","genpkey","-algorithm","ED25519","-out",str(private))
        command("openssl","pkey","-in",str(private),"-pubout","-out",str(public))
        # Create actual export through original application logic, not a handcrafted import file.
        export=app/"_test_export.mjs";export.write_text(EXPORT)
        data=root/"synthetic-data.json"
        command("node",str(export),str(data));export.unlink()
        archive=root/"calendar.zip";ref="refs/heads/main"
        result=create_backup(repo,ref,commit,archive,private,public,approved=True)
        shutil.rmtree(repo)
        assert not repo.exists()
        out=root/"restore";out.mkdir(mode=0o700)
        restored=restore_backup(archive,public,out,expected_ref=ref,expected_commit=commit,expected_archive_sha256=result["sha256"])
        app=restored/"calendar"
        for name,blob in ASSETS.items():
            assert git(restored,"hash-object",str(app/name)).decode().strip()==blob
        test=app/"_test_import.mjs";test.write_text(IMPORT)
        print(command("node",str(test),str(data)).decode().strip());test.unlink()
        assert not git(restored,"status","--porcelain")
        # Serve restored static build on loopback; verify every asset and real browser rendering.
        handler=partial(SimpleHTTPRequestHandler,directory=str(app))
        server=ThreadingHTTPServer(("127.0.0.1",0),handler)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        base=f"http://127.0.0.1:{server.server_port}/"
        try:
            for name in ASSETS:
                with urllib.request.urlopen(base+name,timeout=10) as response:
                    assert response.status==200 and response.read()==(app/name).read_bytes()
            # Standard disposable GitHub runner only, no production secrets or credentials.
            browser=shutil.which("google-chrome") or shutil.which("chromium")
            require(browser,"browser unavailable")
            dom=subprocess.check_output([browser,"--headless","--disable-gpu","--disable-dev-shm-usage","--no-sandbox","--no-first-run","--user-data-dir="+str(root/"browser"),"--virtual-time-budget=5000","--dump-dom",base],stderr=subprocess.PIPE,timeout=60).decode()
            import re
            require("G Calendar" in dom and re.search(r'id="todayLabel">[^<]+</p>',dom) and 'data-storage="blocked"' not in dom,"restored app failed browser initialization")
            print("RECOVERY_BROWSER_OK: G Calendar rendered from restored ZIP")
        finally:
            server.shutdown();server.server_close();thread.join()
        print("RECOVERY_APP_OK: origin="+ORIGIN+" assets="+str(len(ASSETS))+" snapshot="+commit+" zip_sha256="+result["sha256"])
if __name__=="__main__":
    run()
