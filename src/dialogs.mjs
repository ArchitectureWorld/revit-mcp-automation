import path from 'node:path';
import { readFile, writeFile, mkdir, unlink, appendFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
const execute = promisify(execFile);

export function automaticAcknowledgement(dialog) {
  if (dialog.restricted) return null;
  const text = dialog.title + '\n' + dialog.message;
  if (/删除|移除|清空|清除|重置|替换|擦除|覆盖|丢弃|放弃|未保存|不可撤销|同步|中心文件|卸载|登录|密码|验证|证书|签名|信任|许可|上传|共享|发送|授权|权限|delete|remove|clear|reset|replace|erase|purge|overwrite|discard|unsaved|irrevers|synchron|central model|unload|sign.?in|log.?in|password|authentic|certificate|unsigned|license|upload|sharing|permission/i.test(text)) return null;
  const buttons = dialog.buttons.filter(b => b.enabled && !/帮助|详细|展开|help|details|more/i.test(b.label));
  if (buttons.length !== 1) return null;
  const label = buttons[0].label.replace(/[&_\s]/g, '').replace(/\([A-Za-z]\)$/, '');
  return /^(确定|确认|关闭|OK|Close)$/i.test(label) ? buttons[0] : null;
}

export class RevitDialogs {
  constructor(root) { this.root = root; }
  async invoke(state, action, fields = {}) {
    const settings = JSON.parse(await readFile(path.join(this.root, 'settings.json'), 'utf8'));
    if (!state?.managed || !state.startedUtc) throw new Error('No authenticated managed Revit desktop is available.');
    const dir = path.join(this.root, 'state', 'dialog-requests');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, randomUUID() + '.json');
    await writeFile(file, JSON.stringify({ action, pid: state.pid, startedUtc: state.startedUtc, revitExe: settings.revitExe, ...fields }));
    try {
      const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(this.root, 'scripts', 'Revit-Dialog.ps1'), '-InputFile', file], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
      return JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
    } finally { await unlink(file).catch(() => {}); }
  }
  async inspect(state) {
    const inspected = await this.invoke(state, 'inspect');
    try {
      const lines = (await readFile(path.join(this.root, 'dialogs', state.pid + '.jsonl'), 'utf8')).trim().split('\n').slice(-10);
      inspected.history = lines.filter(Boolean).map(line => JSON.parse(line));
    } catch { inspected.history = []; }
    return inspected;
  }
  async eventPending(state) {
    try {
      const entry = JSON.parse(await readFile(path.join(this.root, 'dialogs', 'current-' + state.pid + '.json'), 'utf8'));
      return entry.status === 'shown' ? entry : null;
    } catch { return null; }
  }
  async click(state, fields) {
    const result = await this.invoke(state, 'click', fields);
    await mkdir(path.join(this.root, 'dialogs'), { recursive: true });
    await appendFile(path.join(this.root, 'dialogs', 'clicks.jsonl'), JSON.stringify({ ...result, utc: new Date().toISOString() }) + '\n');
    return result;
  }
}
