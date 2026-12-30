import net from 'node:net';
import path from 'node:path';
import { readdir, readFile, writeFile, mkdir, open, unlink, rename } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { setTimeout as abortableSleep } from 'node:timers/promises';
import { RevitDialogs, automaticAcknowledgement } from './dialogs.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const missing = error => error.code === 'ENOENT';
export class RevitBroker {
  constructor(root) {
    this.root = path.resolve(root);
    this.tail = Promise.resolve();
    this.dialogController = new RevitDialogs(this.root);
    this.operations = new Map();
    this.hifcProgressMs = 15000;
    this.activeOperation = null;
  }
  async settings() {
    return JSON.parse(await readFile(path.join(this.root, 'settings.json'), 'utf8'));
  }
  async state() {
    try { return JSON.parse(await readFile(path.join(this.root, 'state', 'managed.json'), 'utf8')); }
    catch (error) { if (missing(error)) return null; throw error; }
  }
  validate(state) {
    if (!state?.managed) throw new Error('Refusing an unmanaged Revit instance.');
    if (!Number.isInteger(state.pid) || state.pid <= 0) throw new Error('Invalid worker PID identity.');
    if (state.port === 8080) throw new Error('Refusing legacy port 8080; it may belong to a working Revit instance.');
    if (!Number.isInteger(state.port) || state.port < 1024 || state.port > 65535) throw new Error('Invalid isolated worker port.');
    if (!state.session || !state.token || state.version !== '2020') throw new Error('Invalid worker session identity.');
  }
  async rpc(state, method, params = {}) {
    this.validate(state);
    const longWrite = method === 'automation_hifc' && ['apply','export_ifc','export_workbook'].includes(params.command);
    return this.#request(state, method, params, longWrite ? 1210000 : undefined);
  }
  #selectionReads = new Map();
  // Keep one read in flight per Revit main thread. A delayed external event
  // must not build up a queue or make the next poll discard its reply.
  async #readSelection(state, waitMs) {
    const key = JSON.stringify([state.pid, state.session, state.startedUtc, state.port]);
    let pending = this.#selectionReads.get(key);
    if (!pending) {
      pending = this.#request(state, 'automation_work_selection', {}, 18000).catch(() => null);
      this.#selectionReads.set(key, pending);
      pending.then(() => {
        setTimeout(() => {
          if (this.#selectionReads.get(key) === pending) this.#selectionReads.delete(key);
        }, 3500).unref();
      });
    }
    const timeout = new AbortController();
    try {
      const snapshot = await Promise.race([pending, abortableSleep(waitMs, undefined, {signal:timeout.signal})]);
      if (snapshot !== undefined && this.#selectionReads.get(key) === pending) this.#selectionReads.delete(key);
      return snapshot;
    } finally { timeout.abort(); }
  }
  // Interactive instances may be observed only through this fixed, read-only method.
  // They never enter the managed queue, launch logic, or command dispatcher.
  async #registeredStates() {
    const dir = path.join(this.root, 'state', 'interactive');
    const names = await readdir(dir).catch(error => { if (missing(error)) return []; throw error; });
    const workers = names.filter(name => /^interactive-[1-9]\d*\.json$/.test(name))
      .map(name => ({file:path.join(dir,name), session:name.slice(0,-5)}));
    workers.push({file:path.join(this.root, 'state', 'managed.json')});
    const registered = await Promise.all(workers.map(async ({file,session}) => {
      try {
        const state = JSON.parse(await readFile(file, 'utf8'));
        if (state.managed !== !session || !Number.isInteger(state.pid) || state.pid<=0 ||
            !state.startedUtc || !state.session || !state.token || state.version!=='2020' ||
            !Number.isInteger(state.port) || state.port<1024 || state.port>65535 || state.port===8080 ||
            (session && (state.session!==session || session!=='interactive-'+state.pid)) || !alive(state.pid)) return;
        return state;
      } catch { return undefined; }
    }));
    return registered.filter(Boolean);
  }
  async listSessions() {
    const sessions = await this.#registeredStates();
    const observed = await Promise.all(sessions.map(async state => {
      try {
        if (state.managed) return { ...await this.status(), managed:true };
        const info = await this.#request(state, 'automation_transport_status', {}, 2000);
        if (!['pid','managed','session','version','startedUtc'].every(key => info[key] === state[key])) return;
        return { pid:info.pid, version:info.version, managed:false, startedUtc:info.startedUtc, access:'selection-only' };
      } catch { return { pid:state.pid, managed:state.managed, available:false }; }
    }));
    return observed.filter(Boolean);
  }
  async workSelections() {
    const active = await this.#registeredStates();
    const frames = await Promise.all(active.map(async state => {
      try {
        const snapshot = await this.#readSelection(state, active.length > 1 ? 350 : 2500);
        if (!snapshot) return;
        if (['pid','session','managed','version','startedUtc'].some(k=>snapshot[k]!==state[k])) return;
        const f = snapshot.frame;
        if (!f || f.schema!=='native-selection/1' || f.scope!=='element-ids' ||
            f.target?.appRef!=='revit' || !Array.isArray(f.ctx?.objectRefs) ||
            f.ctx.objectRefs.length>200 || !f.ctx.objectRefs.every(x=>typeof x==='string' && /^[1-9]\d*$/.test(x)) ||
            !Number.isSafeInteger(f.capturedAtMs) || Math.abs(Date.now()-f.capturedAtMs)>4000) return;
        const {appRef,documentName,instanceRef,documentRef}=f.target;
        if (documentName!==null && (typeof documentName!=='string' || path.win32.basename(documentName)!==documentName)) return;
        return {schema:f.schema,scope:f.scope,sequence:f.sequence,capturedAtMs:f.capturedAtMs,
          target:{appRef,documentName,instanceRef,documentRef},
          ctx:{selectionRevision:f.ctx.selectionRevision,objectRefs:f.ctx.objectRefs}};
      } catch { return undefined; }
    }));
    return frames.filter(Boolean);
  }
  async #request(state, method, params, timeout) {
    const settings = timeout ? {} : await this.settings();
    const id = randomUUID();
    const payload = JSON.stringify({ token: state.token, request: { jsonrpc: '2.0', id, method, params } }) + '\n';
    if (Buffer.byteLength(payload) > 8 * 1024 * 1024) throw new Error('Request exceeds 8 MiB.');
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: '127.0.0.1', port: state.port });
      const chunks = [];
      let bytes = 0, done = false;
      const finish = (error, value) => {
        if (done) return;
        done = true;
        socket.destroy();
        if (error) reject(error); else resolve(value);
      };
      socket.setTimeout(timeout ?? settings.commandTimeoutMs ?? 120000);
      socket.on('connect', () => socket.write(payload));
      socket.on('error', error => finish(error));
      socket.on('timeout', () => finish(new Error('Revit did not respond before the command deadline; the command was not replayed.')));
      socket.on('end', () => { if (!done) finish(new Error('Revit closed the connection before returning a complete response; the command was not replayed.')); });
      socket.on('data', data => {
        chunks.push(data); bytes += data.length;
        if (bytes > 16 * 1024 * 1024) { finish(new Error('Revit response exceeds 16 MiB.')); return; }
        if (!data.includes(10)) return;
        try {
          const response = JSON.parse(Buffer.concat(chunks).toString('utf8').trim());
          if (response.id !== id) throw new Error('Revit response identity mismatch.');
          if (response.error) throw new Error(response.error.message ?? String(response.error));
          finish(null, response.result);
        } catch (error) { finish(error); }
      });
    });
  }
  async verify(state) {
    const status = await this.rpc(state, 'automation_status');
    if (status.pid !== state.pid || status.session !== state.session || status.managed !== true || status.version !== '2020') {
      throw new Error('Revit worker PID/session identity mismatch. No model command was sent.');
    }
    return { ...status, running: true, port: state.port };
  }
  async status() {
    const state = await this.state();
    if (!state) return { running: false, version: '2020', isolated: true };
    this.validate(state);
    if (!alive(state.pid)) return { running: false, stalePid: state.pid, version: '2020', isolated: true };
    if (await this.dialogController.eventPending(state)) {
      await this.transportIdentity(state);
      const dialogs = await this.dialogController.inspect(state);
      if (dialogs.dialogs.length) return { running: true, pid: state.pid, version: '2020', dialogBlocked: true, ...dialogs };
    }
    return this.verify(state);
  }
  async transportIdentity(state) {
    const identity = await this.rpc(state, 'automation_transport_status');
    if (identity.pid !== state.pid || identity.session !== state.session || identity.managed !== true) throw new Error('Revit transport identity mismatch.');
    return identity;
  }
  async dialogState() {
    const state = await this.state();
    this.validate(state);
    if (!alive(state.pid)) throw new Error('The managed Revit process has exited.');
    await this.transportIdentity(state);
    return state;
  }
  async inspectDialogs() { return this.dialogController.inspect(await this.dialogState()); }
  async clickDialog(fields) { return this.dialogController.click(await this.dialogState(), fields); }
  operationSummary(operation) {
    return { operationId: operation.id, method: operation.method, status: operation.status, pid: operation.pid,
      startedUtc: operation.startedUtc, finishedUtc: operation.finishedUtc,
      dialogs: operation.dialogs, result: operation.result, error: operation.error,
      instruction: operation.status === 'waiting_for_dialog' ? 'Inspect with get_revit_dialogs, choose an observed button with click_revit_dialog_button, then use get_revit_operation_result. The original command is still running; do not submit it again.' : undefined };
  }
  async persistOperation(operation) {
    if (!operation.exposed) return;
    const dir = path.join(this.root, 'operations'); await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, operation.id + '.json'), JSON.stringify({ ...this.operationSummary(operation), ownerPid: process.pid }, null, 2));
  }
  async operationResult(id, waitMs = 10000) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid operation ID.');
    const deadline = Date.now() + Math.min(waitMs, 30000);
    while (true) {
      const local = this.operations.get(id);
      let snapshot;
      if (local) snapshot = this.operationSummary(local);
      else {
        snapshot = JSON.parse(await readFile(path.join(this.root, 'operations', id + '.json'), 'utf8'));
        if (!alive(snapshot.ownerPid) && ['running', 'waiting_for_dialog'].includes(snapshot.status)) {
          snapshot.status = 'outcome_unknown'; snapshot.instruction = 'The original MCP connection ended. Inspect the model after resolving the dialog; do not replay a model write automatically.';
        }
        delete snapshot.ownerPid;
      }
      if (!['running', 'waiting_for_dialog'].includes(snapshot.status) || Date.now() >= deadline) return snapshot;
      await sleep(200);
    }
  }
  async monitorDialogs(state, operation, abort, block) {
    let probes = 0;
    const automaticAttempts = new Set();
    while (!abort.signal.aborted) {
      try { await abortableSleep(1000, undefined, { signal: abort.signal }); }
      catch { return; }
      const event = await this.dialogController.eventPending(state);
      // Native Revit dialogs signal through the add-in; the occasional fallback
      // also detects custom WPF dialogs that do not raise DialogBoxShowing.
      if (!event && ++probes % 4 !== 0) continue;
      let observed;
      try { observed = await this.dialogController.inspect(state); }
      catch { continue; }
      if (abort.signal.aborted || !observed.dialogs.length) continue;
      const dialog = observed.dialogs[0];
      const button = automaticAcknowledgement(dialog);
      const snapshotKey = dialog.dialog_handle + ':' + dialog.snapshot_hash;
      if (button && !automaticAttempts.has(snapshotKey)) {
        automaticAttempts.add(snapshotKey);
        try {
          await this.dialogController.click(state, { dialog_handle: dialog.dialog_handle, button_id: button.id,
            snapshot_hash: dialog.snapshot_hash, reason: 'Automatic acknowledgement of a non-destructive single-button notice.' });
          continue;
        } catch { /* A changed snapshot must be inspected again, never guessed. */ }
      }
      operation.status = 'waiting_for_dialog'; operation.dialogs = observed.dialogs; operation.exposed = true;
      await this.persistOperation(operation);
      block(new Error('REVIT_DIALOG_PENDING:' + operation.id));
      return;
    }
  }
  async exclusiveLaunch(operation) {
    const dir = path.join(this.root, 'state');
    await mkdir(dir, { recursive: true });
    const lockPath = path.join(dir, 'launch.lock');
    const lockId = randomUUID();
    const deadline = Date.now() + ((await this.settings()).startupTimeoutMs ?? 300000);
    while (true) {
      let lock;
      try { lock = await open(lockPath, 'wx'); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        try {
          const owner = JSON.parse(await readFile(lockPath, 'utf8'));
          if (!alive(owner.pid)) { await unlink(lockPath).catch(() => {}); continue; }
        } catch (error) { if (!missing(error) && !(error instanceof SyntaxError)) throw error; }
        if (Date.now() > deadline) throw new Error('Timed out waiting for another MCP client to finish launching Revit.');
        await sleep(250); continue;
      }
      try {
        await lock.writeFile(JSON.stringify({ pid: process.pid, lockId }));
        await lock.close();
        return await operation();
      } finally {
        await lock.close().catch(() => {});
        try {
          const owner = JSON.parse(await readFile(lockPath, 'utf8'));
          if (owner.lockId === lockId) await unlink(lockPath);
        } catch (error) { if (!missing(error)) console.error('Could not release Revit launch lock:', error.message); }
      }
    }
  }
  async ensureWorker() {
    let state = await this.state();
    if (state) {
      this.validate(state);
      if (alive(state.pid)) { await this.verify(state); return state; }
    }
    return this.exclusiveLaunch(async () => {
      state = await this.state();
      if (state) {
        this.validate(state);
        if (alive(state.pid)) { await this.verify(state); return state; }
      }
      const pendingPath = path.join(this.root, 'state', 'pending.json');
      let pending;
      try { pending = JSON.parse(await readFile(pendingPath, 'utf8')); }
      catch (error) { if (!missing(error)) throw error; }
      if (pending?.pid && !alive(pending.pid)) {
        await unlink(pendingPath);
        pending = null;
      }
      if (pending) return this.waitForReady(pending);
      const session = randomUUID();
      const token = randomBytes(32).toString('hex');
      pending = { session, token, version: '2020', managed: true, startedAt: Date.now() };
      await writeFile(pendingPath, JSON.stringify(pending));
      const env = { ...process.env, REVIT_MCP_AUTOMATION_ROOT: this.root, REVIT_MCP_AUTOMATION_SESSION: session, REVIT_MCP_AUTOMATION_TOKEN: token };
      await new Promise((resolve, reject) => {
        const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(this.root, 'scripts', 'Start-Worker.ps1')], { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', data => { stderr += data.toString(); });
        child.on('error', reject);
        child.on('exit', code => code === 0 ? resolve() : reject(new Error('Could not launch isolated Revit: ' + stderr.slice(0, 1500))));
      });
      return this.waitForReady(pending);
    });
  }
  async waitForReady(pending) {
      const settings = await this.settings();
      const { session, token } = pending;
      const readyPath = path.join(this.root, 'state', 'ready', session + '.json');
      const pendingPath = path.join(this.root, 'state', 'pending.json');
      const deadline = pending.startedAt + (settings.startupTimeoutMs ?? 300000);
      while (true) {
        try {
          const ready = JSON.parse(await readFile(readyPath, 'utf8'));
          if (ready.error) throw new Error('Revit startup failed: ' + ready.error);
          if (ready.session !== session || ready.token !== token) throw new Error('New Revit worker identity mismatch.');
          await this.verify(ready);
          const target = path.join(this.root, 'state', 'managed.json');
          const temp = target + '.' + session + '.tmp';
          await writeFile(temp, JSON.stringify(ready, null, 2));
          await rename(temp, target);
          await unlink(pendingPath).catch(error => { if (!missing(error)) throw error; });
          return ready;
        } catch (error) { if (!missing(error)) throw error; }
        if (!pending.pid) {
          try {
            const receipt = JSON.parse((await readFile(path.join(this.root, 'state', 'launch-' + session + '.json'), 'utf8')).replace(/^\uFEFF/, ''));
            if (receipt.session !== session) throw new Error('Launch receipt session mismatch.');
            pending.pid = receipt.pid;
            await writeFile(pendingPath, JSON.stringify(pending));
          } catch (error) { if (!missing(error)) throw error; }
        }
        if (pending.pid && !alive(pending.pid)) throw new Error('Pending Revit startup exited before its bridge became ready.');
        if (Date.now() > deadline) throw new Error('Revit startup is still pending (PID ' + (pending.pid ?? 'not yet reported') + '). No duplicate instance was launched. Check the isolated instance licensing/journal logs.');
        await sleep(250);
      }
  }
  sendCommand(method, params = {}, expected = null) {
    if (this.activeOperation?.status === 'waiting_for_dialog') return Promise.reject(new Error('REVIT_DIALOG_PENDING:' + this.activeOperation.id));
    let resolveResult, rejectResult;
    const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
    const run = async () => {
      const operation = { id: randomUUID(), method, status: 'running', startedUtc: new Date().toISOString() };
      const abort = new AbortController();
      let progressTimer;
      try {
        const bound = method === 'automation_hifc';
        const state = bound ? await this.state() : await this.ensureWorker();
        if (bound) {
          if (!state || !expected || state.pid !== expected.pid || state.session !== expected.session || !alive(state.pid))
            throw new Error('H-IFC session changed. Bind the current managed document again.');
          this.validate(state);
          const status = await this.verify(state);
          if (expected.path && (status.documentPath?.toLowerCase() !== expected.path.toLowerCase() ||
              status.projectUniqueId !== expected.project_uid))
            throw new Error('H-IFC document changed. Bind the current document again.');
          if (['apply','export_ifc','export_workbook'].includes(params.command)) {
            operation.exposed = true;
            operation.pid = state.pid;
            await this.persistOperation(operation);
          }
        }
        operation.pid = state.pid;
        this.activeOperation = operation; this.operations.set(operation.id, operation);
        this.monitorDialogs(state, operation, abort, rejectResult).catch(() => {});
        if (bound && operation.exposed) {
          progressTimer = setTimeout(() => {
            if (operation.status === 'running') resolveResult({
              ...this.operationSummary(operation),
              instruction:'Query get_revit_operation_result with this operationId. Do not send the write again.'
            });
          }, this.hifcProgressMs);
        }
        const native = await this.rpc(state, method, params);
        operation.status = native?.success === false ? 'failed' : 'completed'; operation.result = native;
        resolveResult(method === 'automation_hifc' ? { ...native, operationId:operation.id } : native);
      } catch (error) {
        operation.status = 'outcome_unknown'; operation.error = error.message;
        if (operation.exposed) error.operationId = operation.id;
        rejectResult(error);
      } finally {
        clearTimeout(progressTimer);
        abort.abort(); operation.finishedUtc = new Date().toISOString();
        if (this.activeOperation === operation) this.activeOperation = null;
        await this.persistOperation(operation);
        if (!operation.exposed) this.operations.delete(operation.id);
      }
    };
    const actualCompletion = this.tail.then(run, run);
    this.tail = actualCompletion.catch(() => {});
    return result;
  }
}
