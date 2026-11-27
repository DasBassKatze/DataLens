import argparse
import getpass
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError('HTTP redirects are not permitted')

OPENER = urllib.request.build_opener(NoRedirect(), urllib.request.ProxyHandler({}))
MAX_RESPONSE = 128 * 1024

def call(url, data, headers=None, timeout=30):
    payload = json.dumps(data, ensure_ascii=False).encode('utf-8')
    if len(payload) > 64 * 1024:
        raise ValueError('Request exceeds limit')
    req = urllib.request.Request(url, payload, {'Content-Type': 'application/json', **(headers or {})}, method='POST')
    with OPENER.open(req, timeout=timeout) as response:
        raw = response.read(MAX_RESPONSE + 1)
    if len(raw) > MAX_RESPONSE:
        raise ValueError('Response exceeds limit')
    return json.loads(raw)

def check_server(value):
    u = urllib.parse.urlsplit(value)
    if u.scheme not in ('http', 'https') or not u.hostname or u.username or u.password or u.query or u.fragment or u.path not in ('', '/'):
        raise ValueError('SERVER_URL must be an HTTPS origin')
    if u.scheme != 'https' and u.hostname not in ('localhost', '127.0.0.1', '::1'):
        raise ValueError('Unencrypted HTTP is allowed only on loopback')
    return value.rstrip('/')

def check_ollama(value):
    u = urllib.parse.urlsplit(value)
    if u.scheme != 'http' or u.hostname not in ('localhost', '127.0.0.1', '::1', 'host.docker.internal', 'ollama') or u.username or u.password or u.query or u.fragment or u.path not in ('', '/'):
        raise ValueError('OLLAMA_URL must point to a trusted local Ollama instance')
    return value.rstrip('/')

def infer(job, ollama, model):
    if set(job) != {'id', 'lease', 'messages', 'format'} or not re.fullmatch(r'[a-f0-9-]{36}', job['id']) or not re.fullmatch(r'[a-f0-9]{64}', job['lease']):
        raise ValueError('Invalid job envelope')
    messages = job['messages']
    if not isinstance(messages, list) or len(messages) != 2 or [m.get('role') for m in messages] != ['system', 'user']:
        raise ValueError('Invalid messages')
    if any(set(m) != {'role', 'content'} or not isinstance(m['content'], str) or len(m['content']) > 20000 for m in messages):
        raise ValueError('Invalid message content')
    if not isinstance(job['format'], dict) or len(json.dumps(job['format'])) > 20000:
        raise ValueError('Invalid schema')
    response = call(ollama + '/api/chat', {'model': model, 'messages': messages, 'format': job['format'], 'stream': False, 'think': False, 'keep_alive': '10m', 'options': {'temperature': 0, 'num_ctx': 8192, 'num_predict': 2048}}, timeout=180)
    content = response.get('message', {}).get('content', '')
    if not isinstance(content, str) or len(content) > 64000:
        raise ValueError('Invalid model response')
    return json.loads(content)

def main():
    parser = argparse.ArgumentParser(description='DataLens: outbound-only local model connector')
    parser.add_argument('--server', default=os.getenv('SERVER_URL', ''))
    parser.add_argument('--ollama', default=os.getenv('OLLAMA_URL', 'http://127.0.0.1:11434'))
    parser.add_argument('--model', default=os.getenv('MODEL_NAME', 'qwen3.5:9b-q4_K_M'))
    args = parser.parse_args()
    server, ollama = check_server(args.server), check_ollama(args.ollama)
    if not re.fullmatch(r'[a-zA-Z0-9_.:/-]{1,100}', args.model) or 'cloud' in args.model.lower():
        raise ValueError('Only local model names are permitted')
    secret_file = os.getenv('AGENT_TOKEN_FILE')
    secret = Path(secret_file).read_text(encoding='utf-8').strip() if secret_file else os.getenv('AGENT_TOKEN') or getpass.getpass('Agent token: ')
    if not re.fullmatch(r'[a-f0-9]{64}', secret):
        raise ValueError('Agent token must contain 64 hexadecimal characters')
    headers = {'Authorization': 'Bearer ' + secret}
    print('DataLens agent started. Only metadata is logged. Press Ctrl+C to stop.', flush=True)
    while True:
        try:
            response = call(server + '/api/agent/poll', {'model': args.model}, headers)
            job = response.get('job')
            if job:
                print('Received inference job', flush=True)
                try:
                    output = infer(job, ollama, args.model)
                    result = {'lease': job['lease'], 'output': output}
                except (ValueError, KeyError, TypeError):
                    result = {'lease': job['lease'], 'error': 'invalid_output'}
                except Exception:
                    result = {'lease': job['lease'], 'error': 'model_unavailable'}
                call(server + '/api/agent/jobs/' + job['id'] + '/complete', result, headers)
                print('Inference job completed', flush=True)
            time.sleep(3)
        except KeyboardInterrupt:
            print('Agent stopped.', flush=True)
            return
        except Exception:
            print('Connection unavailable; retrying in 10 seconds.', flush=True)
            time.sleep(10)

if __name__ == '__main__':
    main()
