"""Fail-closed local integration with the existing four-copy G Audit core.
Trusted controller only. This is not a production authentication service."""
import hashlib,json,os,selectors,subprocess,sys,uuid
from pathlib import Path
from threading import RLock

def digest(value):
    return hashlib.sha256(json.dumps(value,ensure_ascii=True,sort_keys=True,separators=(",",":"),allow_nan=False).encode()).hexdigest()

class AuditUnavailable(RuntimeError):pass

class AuditSession:
    def __init__(self,root,evidence_directory=None,retention_config=None):
        if retention_config is not None and evidence_directory is None:raise AuditUnavailable('evidence directory required')
        self.require_retention=retention_config is not None
        self.lock=RLock()
        self.failed=False
        self.sequence=0
        self.closed=False
        self.last_hash=None
        self.process=subprocess.Popen(["node",str(Path(__file__).resolve().parents[1]/"audit"/"bridge.mjs"),str(root)]+([str(evidence_directory)] if evidence_directory is not None else [])+([str(retention_config)] if retention_config is not None else []),
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=None,bufsize=0,
            env={"PATH":os.environ["PATH"],"LANG":"C.UTF-8"})
        try:
            ready=self.receive()
            if ready.get("ready") is not True:raise AuditUnavailable("audit did not start")
            self.ledger=ready["ledgerId"]
        except BaseException:
            self.abort()
            raise
    def receive(self):
        import time
        deadline=time.monotonic()+15
        buf=bytearray()
        with selectors.DefaultSelector() as sel:
            sel.register(self.process.stdout,selectors.EVENT_READ)
            while len(buf)<4096:
                remaining=deadline-time.monotonic()
                if remaining<=0 or not sel.select(remaining):raise AuditUnavailable("audit response timeout")
                chunk=self.process.stdout.read(1)
                if not chunk:raise AuditUnavailable("audit disconnected")
                if chunk==b"\n":return json.loads(buf)
                buf.extend(chunk)
        raise AuditUnavailable("audit response too large")
    def exchange(self,msg):
        if self.failed or self.closed:raise AuditUnavailable("audit unavailable")
        try:
            data=json.dumps(msg,separators=(",",":")).encode()+b"\n"
            self.process.stdin.write(data)
            self.process.stdin.flush()
            return self.receive()
        except BaseException as e:
            self.failed=True
            raise AuditUnavailable("audit acknowledgement failed") from e
    def append(self,kind,value):
        with self.lock:
            operation={"operationId":uuid.uuid4().hex,"kind":kind,"payloadDigest":digest(value)}
            reply=self.exchange({"type":"append","operation":operation})
            try:
                r=reply["record"]
                assert all(r[k]==v for k,v in operation.items())
                assert r["ledgerId"]==self.ledger and r["sequence"]==self.sequence+1
                assert reply["anchoredThrough"]==r["sequence"]
                assert not self.require_retention or reply["retainedThrough"]==r["sequence"]
                assert self.last_hash is None or r["previousHash"]==self.last_hash
                assert len(r["hash"])==64
            except (KeyError,TypeError,AssertionError) as e:
                self.failed=True
                raise AuditUnavailable("audit receipt mismatch") from e
            self.sequence=r["sequence"]
            self.last_hash=r["hash"]
            return operation["operationId"]
    def invoke(self,action,details,call):
        # Serialize requests and outcomes; do not allow further actions on failure.
        with self.lock:
            request=self.append("REQUEST",{"action":action,"details":details})
            try:
                result=call()
            except BaseException as e:
                self.append("ERROR",{"request":request,"error":type(e).__name__})
                raise
            self.append("RESULT",{"request":request,"result":result})
            return result
    def finish(self):
        with self.lock:
            r=self.exchange({"type":"finish"})
            if r.get("finished") is not True or r.get("sequence")!=self.sequence or (self.last_hash is not None and r.get("head")!=self.last_hash):
                self.failed=True
                raise AuditUnavailable("final audit verification failed")
            self.process.stdin.close()
            if self.process.wait(timeout=15)!=0:raise AuditUnavailable("audit service failed")
            self.process.stdout.close()
            self.closed=True
            return r
    def abort(self):
        self.failed=True
        if self.process.poll() is None:self.process.kill()
        self.process.wait(timeout=15)
        for f in (self.process.stdin,self.process.stdout):
            if f and not f.closed:f.close()

class AuditedGateway:
    """Only trusted host code can instantiate the underlying Gateway."""
    def __init__(self,gateway,audit):
        if type(audit) is not AuditSession:raise AuditUnavailable("verified audit session required")
        self.gateway=gateway
        self.audit=audit
    def execute(self,actor,request):
        g=self.gateway.grants.get(request.get("task")) if isinstance(request,dict) and isinstance(request.get("task"),str) else None
        details={"actor":actor,"request":request}
        if g is not None:
            details["grant"]={"sourceDigest":g.source_digest,"image":g.image_id,"argv":list(g.argv),"expires":g.expires,"timeout":g.timeout}
        return self.audit.invoke("gateway.execute",details,lambda:self.gateway.execute(actor,request))
