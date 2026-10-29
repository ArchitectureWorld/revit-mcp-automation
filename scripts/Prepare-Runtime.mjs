import { fileURLToPath } from 'node:url';
import { writeFile, readFile } from 'node:fs/promises';
const root = new URL('../', import.meta.url);
const target = new URL('node_modules/mcp-server-for-revit/build/utils/ConnectionManager.js', root);
const original = await readFile(target, 'utf8');
if (!original.includes('RevitClientConnection') && !original.includes('src/runtime.mjs')) throw new Error('Unexpected upstream connection manager; refusing to patch it.');
await writeFile(target, `// Local isolated worker adapter; original package snapshot is 1.0.0.\nimport { broker } from '../../../../src/runtime.mjs';\nexport async function withRevitConnection(operation) {\n  return operation({ sendCommand: (method, params = {}) => broker.sendCommand(method, params) });\n}\n`);
console.log('Prepared isolated MCP runtime:', fileURLToPath(target));
const codeTarget = new URL('node_modules/mcp-server-for-revit/build/tools/send_code_to_revit.js', root);
let codeTool = await readFile(codeTarget, 'utf8');
if (!codeTool.includes('transactionMode: z.enum')) {
  if (!codeTool.includes('parameters: args.parameters || [],')) throw new Error('Unexpected upstream code tool; refusing to patch it.');
  codeTool = codeTool.replace('registerSendCodeToRevitTool(server)', 'registerSendCodeToRevitTool(server, connection = withRevitConnection)')
    .replace('code: z', 'transactionMode: z.enum(["auto", "none"]).optional().describe("Use none for Save/SaveAs or code that manages its own transactions; auto wraps code in a transaction."),\n        code: z')
    .replace('parameters: args.parameters || [],', 'parameters: args.parameters || [],\n        transactionMode: args.transactionMode ?? "auto",')
    .replace('await withRevitConnection(async', 'await connection(async');
  await writeFile(codeTarget, codeTool);
}
console.log('Preserved Revit 2020 transactionMode capability.');
