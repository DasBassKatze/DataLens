import os
import secrets
from pathlib import Path
root=Path('secrets')
root.mkdir(mode=0o700, exist_ok=True)
for name,value in [('admin_password',secrets.token_urlsafe(24)),('agent_token',secrets.token_hex(32)),('search_key','')]:
    path=root/(name+'.txt')
    try:
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w',encoding='utf-8') as f:
            f.write(value+'\n')
        if hasattr(os,'geteuid') and os.geteuid()==0:
            os.chown(path,1000,1000)
        print('Created '+str(path))
    except FileExistsError:
        print('Kept existing '+str(path))
print('No secret values were printed. Container UID 1000 must be able to read these files.')
