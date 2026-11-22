"""Read-only, bounded runtime diagnostics. Never exports the Hub token."""
import json,os,re,time,urllib.request,urllib.error
token=os.environ['HF_TOKEN']
root='https://huggingface.co/api/spaces/china12n/synx-cloud-ai-27b'
headers={'Authorization':'Bearer '+token,'User-Agent':'SynxRuntimeDiagnostics/1.0'}
with urllib.request.urlopen(urllib.request.Request(root,headers=headers),timeout=15)as response:info=json.load(response)
print('SPACE_RUNTIME',json.dumps({'sha':info.get('sha'),'runtime':info.get('runtime')},default=str))
def safe(line):
 line=line.replace(token,'[REDACTED]')
 line=re.sub(r'(?:hf_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)','[REDACTED]',line)
 line=re.sub(r'(https?://[^\s\"?]+)\?[^\s\"]+',r'\1?[REDACTED]',line)
 return line
try:
 request=urllib.request.Request(root+'/logs/build',headers={**headers,'Accept':'text/event-stream'})
 with urllib.request.urlopen(request,timeout=6)as response:
  end=time.monotonic()+15;total=0
  while time.monotonic()<end and total<100000:
   line=response.readline()
   if not line:break
   total+=len(line);print(safe(line.decode(errors='replace').rstrip()),flush=True)
except Exception as e:print('BUILD_LOG_READ_ENDED',type(e).__name__)
