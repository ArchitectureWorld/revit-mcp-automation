import argparse
import json
import os
from pathlib import Path
import re
import tomllib

root = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser()
parser.add_argument('action', choices=['stage', 'apply', 'restore'])
parser.add_argument('--config', type=Path, default=Path.home() / '.codex' / 'config.toml')
parser.add_argument('--backup', type=Path, default=root / 'backups' / 'revit-section-before.toml')
args = parser.parse_args()
raw = args.config.read_bytes()
bom = b'\xef\xbb\xbf' if raw.startswith(b'\xef\xbb\xbf') else b''
text = raw[len(bom):].decode('utf-8')
before = tomllib.loads(text)
header = re.search(r'(?m)^\[mcp_servers\.revit\][ \t]*\r?\n', text)
if not header:
    raise SystemExit('No existing [mcp_servers.revit] section; refusing to change a different integration.')
next_header = re.search(r'(?m)^\[', text[header.end():])
end = header.end() + next_header.start() if next_header else len(text)
body = text[header.end():end]
if args.action == 'restore':
    replacement = args.backup.read_bytes().decode('utf-8')
else:
    replacement = body
    newline = '\r\n' if '\r\n' in text else '\n'
    updates = {
        'command': str(root / 'runtime' / 'node.exe'),
        'args': [str(root / 'src' / 'server.mjs')],
        'startup_timeout_sec': 30,
        'tool_timeout_sec': 360,
    }
    for key, value in updates.items():
        pattern = r'(?m)^([ \t]*' + re.escape(key) + r'[ \t]*=[ \t]*)[^\r\n]*'
        rendered = json.dumps(value, ensure_ascii=False)
        if re.search(pattern, replacement):
            replacement = re.sub(pattern, lambda match: match[1] + rendered, replacement)
        else:
            replacement = replacement.rstrip('\r\n') + newline + key + ' = ' + rendered + newline + newline
candidate = text[:header.end()] + replacement + text[end:]
after = tomllib.loads(candidate)
def unrelated(config):
    result = dict(config)
    servers = dict(result.get('mcp_servers', {}))
    servers.pop('revit', None)
    result['mcp_servers'] = servers
    return result
if unrelated(before) != unrelated(after):
    raise SystemExit('Unrelated Codex configuration changed; refusing to save.')
if args.action == 'stage':
    output = root / 'evidence' / 'codex-revit-section-candidate.toml'
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(('[mcp_servers.revit]\n' + replacement).encode('utf-8'))
    print('Candidate Revit section: ' + str(output))
else:
    if args.action == 'apply' and not args.backup.exists():
        args.backup.parent.mkdir(parents=True, exist_ok=True)
        args.backup.write_bytes(body.encode('utf-8'))
    temporary = args.config.with_name(args.config.name + '.revit-automation.tmp')
    temporary.write_bytes(bom + candidate.encode('utf-8'))
    os.replace(temporary, args.config)
    print(json.dumps({'action': args.action, 'config': str(args.config), 'unrelatedSettingsPreserved': True}))
