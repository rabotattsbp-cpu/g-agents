"""Disposable TLS receiver fixture. Not a provisioned independent production host."""
import contextlib,json,os,selectors,subprocess
from pathlib import Path

def openssl(*args):
    subprocess.run(["openssl",*map(str,args)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=30)

@contextlib.contextmanager
def retention_lab(root):
    root=Path(root)
    root.mkdir(mode=0o700)
    store=root/"store";store.mkdir(mode=0o700)
    # Private receiver configuration is never mounted into a guest.
    for role,usage in (("server","serverAuth"),("client","clientAuth")):
        openssl("req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=g-retention-"+role,
            "-addext","subjectAltName=IP:127.0.0.1","-addext","extendedKeyUsage="+usage,
            "-keyout",root/(role+".key"),"-out",root/(role+".crt"))
    openssl("genpkey","-algorithm","ED25519","-out",root/"receiver.key")
    openssl("pkey","-in",root/"receiver.key","-pubout","-out",root/"receiver.pub")
    server_config=root/"server.json"
    server_config.write_text(json.dumps({"directory":str(store),"initialize":True,"host":"127.0.0.1","port":0,
        "cert":str(root/"server.crt"),"key":str(root/"server.key"),"clientCA":str(root/"client.crt"),"receiptPrivateKey":str(root/"receiver.key")}))
    server_config.chmod(0o600)
    process=subprocess.Popen(["node",str(Path(__file__).resolve().parents[1]/"audit"/"retention-server.mjs"),str(server_config)],stdout=subprocess.PIPE,stderr=None,text=True,
        env={"PATH":os.environ["PATH"],"LANG":"C.UTF-8"})
    try:
        with selectors.DefaultSelector() as sel:
            sel.register(process.stdout,selectors.EVENT_READ)
            if not sel.select(15):raise RuntimeError("retention receiver startup timeout")
            ready=json.loads(process.stdout.readline())
        if ready.get("ready") is not True:raise RuntimeError("retention receiver not ready")
        config=root/"client.json"
        config.write_text(json.dumps({"url":"https://127.0.0.1:"+str(ready["port"])+"/checkpoint",
            "ca":str(root/"server.crt"),"cert":str(root/"client.crt"),"key":str(root/"client.key"),"receiptPublicKey":str(root/"receiver.pub")}))
        config.chmod(0o600)
        yield config,store,process
    finally:
        if process.poll() is None:process.terminate()
        try:process.wait(timeout=10)
        except subprocess.TimeoutExpired:process.kill();process.wait(timeout=10)
        process.stdout.close()
