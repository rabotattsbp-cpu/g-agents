"""Explicit, bounded, no-key test. Never sends authenticated inference or private project data."""
import argparse, datetime, json, socket, tempfile, time
from pathlib import Path
from urllib.parse import urlparse
from router import Router, Ledger, OVH, QWEN, GEMMA, read_json, RouterError

CATALOGS={
    'groq':'https://api.groq.com/openai/v1/models',
    'openrouter':'https://openrouter.ai/api/v1/models',
    'ovh_anonymous':'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models'}

def verify_probe_evidence(result,state):
    try:
        p=state['providers']; ovh=p[OVH.name]; usage=result['usage_tokens']
        return (state['budget_usd']==0 and state['mode']=='development_only'
                and set(p)=={QWEN.name,GEMMA.name,OVH.name}
                and result['provider']==OVH.name and result['model']==OVH.model
                and result['attempted']==[OVH.name] and result['requires_review'] is True
                and result['truncated'] is False and result['text'].strip()=='24'
                and type(usage) is int and 0<usage<=OVH.tpm
                and ovh['enabled'] is True and ovh['blocked'] is False
                and ovh['block_reason'] is None and ovh['model']==OVH.model
                and ovh['billing_verification']=='anonymous_test_only'
                and all(ovh[window]['requests']==1 and ovh[window]['tokens_accounted']==usage for window in ('minute','day'))
                and all(p[name]['enabled'] is False and all(p[name][window]['requests']==0 for window in ('minute','day')) for name in (QWEN.name,GEMMA.name)))
    except (KeyError,TypeError,AttributeError): return False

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
                result=r.route({'project':'G AI','task':'math','prompt':'Compute the volume of a box with sides 2, 3 and 4. Return only the integer.','data_class':'synthetic','anonymous_only':True,'max_output_tokens':512})
                state=r.status()
                verified=verify_probe_evidence(result,state)
                report['anonymous_successes']=int(verified)
                report['anonymous_result']={'status':'verified_response' if verified else 'unverified_response','provider':result['provider'],'model':result['model'],'answer_correct':result['text'].strip()=='24','evidence_verified':verified,'truncated':result['truncated'],'usage_tokens':result['usage_tokens']}
            except RouterError as e:
                report['anonymous_result']={'status':'no_verified_response','error':e.code,'provider_state':r.status()['providers'][OVH.name]}
            report['anonymous_result']['elapsed_seconds']=round(time.monotonic()-start,3)
    else: report['anonymous_result']={'status':'not_requested'}
    Path(args.report).write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n')
    print(json.dumps(report,indent=2,ensure_ascii=False))
    return 0 if not args.anonymous_live or report['anonymous_successes'] else 2
if __name__=='__main__': raise SystemExit(main())
