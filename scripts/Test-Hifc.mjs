// Protocol test: exercises the real SDK and dispatcher without opening Revit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerHifc } from '../src/hifc.mjs';
import { RevitBroker } from '../src/broker.mjs';

function boundBroker() {
  const broker = new RevitBroker('.');
  const state = {pid:process.pid, session:'worker', managed:true, version:'2020', port:12345, token:'unit'};
  const target = {pid:state.pid, session:state.session, path:'C:/work.rvt', project_uid:'build'};
  const persisted = [];
  broker.state = async () => state;
  broker.verify = async () => ({documentPath:target.path, projectUniqueId:target.project_uid});
  broker.persistOperation = async op => { if(op.exposed) persisted.push(broker.operationSummary(op)); };
  broker.monitorDialogs = async () => {};
  return {broker,target,persisted};
}

test('H-IFC refuses changed session, document and unbound calls without a new worker or write', async () => {
  const {broker,target}=boundBroker();
  let calls=0;
  broker.rpc=async()=>{calls++;return {};};
  broker.ensureWorker=async()=>{calls++;};
  for(const expected of [null,{...target,session:'old'},{...target,path:'C:/other.rvt'},{...target,project_uid:'old'}]){
    await assert.rejects(broker.sendCommand('automation_hifc',{command:'apply'},expected));
  }
  assert.equal(calls,0);
});

test('a slow IFC export gives the caller an operation ID, then returns its original result once', async () => {
  const {broker,target,persisted}=boundBroker();
  broker.hifcProgressMs=5;
  let calls=0;
  broker.rpc=async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,80));return {path:'X.ifc'};};
  const receipt=await broker.sendCommand('automation_hifc',{command:'export_ifc'},target);
  assert.equal(receipt.status,'running');
  assert.ok(receipt.operationId);
  const pending=await broker.operationResult(receipt.operationId,0);
  assert.equal(pending.status,'running');
  await broker.tail;
  const completed=await broker.operationResult(receipt.operationId,0);
  assert.equal(completed.status,'completed');
  assert.equal(completed.result.path,'X.ifc');
  assert.equal(persisted.at(-1).result.path,'X.ifc');
  assert.equal(calls,1);
});

test('a lost H-IFC write response is recorded for recovery and never retried', async () => {
  const {broker,target,persisted}=boundBroker();
  let calls=0, operationId;
  broker.rpc=async()=>{calls++;throw new Error('interrupted');};
  await assert.rejects(broker.sendCommand('automation_hifc',{command:'apply'},target), error=>{
    operationId=error.operationId; return !!operationId;
  });
  await broker.tail;
  assert.equal((await broker.operationResult(operationId,0)).status,'outcome_unknown');
  assert.equal(persisted.at(-1).operationId,operationId);
  assert.equal(calls,1);
});

test('H-IFC forwards a fixed command and full binding and requires explicit confirmation', async () => {
  const calls = [];
  const broker = {
    async sendCommand(method, request, expected) {
      calls.push({method, request, expected});
      return {success:true};
    },
    async listSessions() { return []; }
  };
  const server = new McpServer({name:'hifc-test', version:'1'});
  registerHifc(server, broker);
  const client = new Client({name:'hifc-client', version:'1'});
  const [a,b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a),client.connect(b)]);
  try {
    const binding = {pid:123, session:'owned', path:'C:/test.rvt', project_uid:'project-1', document_ref:'native-1'};
    assert.equal((await client.listTools()).tools.length, 15);
    const denied = await client.callTool({name:'hifc_apply_changes', arguments:{binding,preview_id:'first',confirm:false}});
    assert.equal(denied.isError,true);
    assert.equal(calls.length,0);
    await client.callTool({name:'hifc_apply_changes', arguments:{binding,preview_id:'first',confirm:true}});
    assert.equal(calls.length,1);
    assert.equal(calls[0].method,'automation_hifc');
    assert.equal(calls[0].request.command,'apply');
    assert.deepEqual(calls[0].expected,binding);
    await client.callTool({name:'hifc_import_workbook',arguments:{
      binding,scan_id:'scan-1',workbook:'C:/review.xlsx',building_uid:'picked',
      level_mappings:{'首层':'level-1'},selected_cells:['F25']
    }});
    assert.equal(calls.at(-1).request.building_uid,'picked');
    assert.deepEqual(calls.at(-1).request.level_mappings,{'首层':'level-1'});
    const edits=await client.callTool({name:'hifc_preview_changes',arguments:{
      binding,scan_id:'scan-1',edits:[{unique_id:'a',slot:'架空'},{unique_id:'a',property_set:'Pset',property:'高度',value:'3'}]
    }});
    assert.equal(edits.isError,true);
    assert.equal(calls.length,2);
    const pending='11223344-1111-2222-3333-aabbccddee00';
    broker.sendCommand = async () => { throw new Error('REVIT_DIALOG_PENDING:'+pending); };
    broker.operationResult = async id => ({operationId:id,status:'waiting_for_dialog'});
    const dialog = await client.callTool({name:'hifc_export_ifc',arguments:{binding,output:'C:/test.ifc'}});
    assert.equal(dialog.isError,true);
    assert.equal(JSON.parse(dialog.content[0].text).operationId,pending);
  } finally {
    await client.close();
    await server.close();
  }
});
