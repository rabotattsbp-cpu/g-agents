"""Explicit, bounded, no-key test. Never sends authenticated inference or private project data."""
import argparse, datetime, json, socket, tempfile, time
from pathlib import Path
from urllib.parse import urlparse
from router import Router, Ledger, OVH, QWEN, GEMMA, read_json, RouterError

CATALOGS={
    'groq':'https://api.groq.com/openai/v1/models',
    'openrouter':'https://openrouter.ai/api/v1/models',
    'ovh_anonymous':'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models'}

def main():
    parser=argparse.ArgumentParser(); parser.add_argument('--anonymous-live',action='store_true'); parser.add_argument('--report',default='live_report.json'); args=parser.parse_args()
    report={'timestamp_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'catalogs':{},'authenticated_inference_requests':0,'anonymous_inference_attempts':0,'anonymous_successes':0,'account_billing_verified':False}
    for name,url in CATALOGS.items():
        try:
            socket.getaddrinfo(urlparse(url).hostname,443)
        except OSError as e:
            report['catalogs'][name]={'status':'dns_failed','detail':str(e)}; continue
        try:
            data=read_json(url); model={'groq':QWEN.model,'openrouter':GEMMA.model,'ovh_anonymous':OVH.model}[name]
            rows=data.get('data',[]); report['catalogs'][name]={'status':'reachable','model_listed':any(isinstance(x,dict) and x.get('id')==model for x in rows) if isinstance(rows,list) else False}
        except Exception as e:
            report['catalogs'][name]={'status':'catalog_unavailable','http_status':getattr(e,'status',None),'error_type':type(e).__name__}
    if args.anonymous_live:
        report['anonymous_inference_attempts']=1
        start=time.monotonic()
        with tempfile.TemporaryDirectory() as temp:
            r=Router(Ledger(Path(temp)/'quota.db'),{OVH.enable_env:'1'})
            try:
                result=r.route({'project':'G AI','task':'math','prompt':'Return only the integer 24, the volume of a box of dimensions 2, 3, 4.','data_class':'synthetic','max_output_tokens':256})
                report['anonymous_successes']=1; report['anonymous_result']={'status':'response_received','provider':result['provider'],'model':result['model'],'answer_correct':result['text'].strip()=='24','text':result['text'],'truncated':result['truncated'],'usage_tokens':result['usage_tokens']}
            except RouterError as e:
                report['anonymous_result']={'status':'no_verified_response','error':e.code,'provider_state':r.status()['providers'][OVH.name]}
            report['anonymous_result']['elapsed_seconds']=round(time.monotonic()-start,3)
    else: report['anonymous_result']={'status':'not_requested'}
    Path(args.report).write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n')
    print(json.dumps(report,indent=2,ensure_ascii=False))
    return 0 if not args.anonymous_live or report['anonymous_successes'] else 2
if __name__=='__main__': raise SystemExit(main())
