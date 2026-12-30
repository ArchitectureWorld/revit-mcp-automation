import { z } from 'zod';

const identity = { pid: z.number().int().positive(), session: z.string().min(1) };
const target = { ...identity, path: z.string().min(1), project_uid: z.string().min(1) };
const bound = { binding: z.object({ ...target, document_ref: z.string().min(1) }).strict() };
const page = { offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(250).optional() };
const profiles = z.enum(['hubei-420626-planning-20261020', 'hubei-planning-industrial-20261208']);
const kind = z.enum(['总图','单体建筑']);
const edit = z.object({
  unique_id: z.string().min(1), slot: z.string().min(1).optional(),
  property_set: z.string().optional(), property: z.string().optional(), value: z.string().optional()
}).strict();
const result = (data, failed = false) => ({
  content:[{type:'text', text:JSON.stringify(data)}], ...(failed ? {isError:true} : {})
});

export function registerHifc(server, broker) {
  const tool = (name, description, schema, action) => server.tool(name, description, schema, async args => {
    try {
      const response = await action(args);
      return result(response, response?.success === false);
    } catch (error) {
      const pending = error.message.match(/REVIT_DIALOG_PENDING:([0-9a-f-]{36})/i);
      if (pending) return result(await broker.operationResult(pending[1], 0), true);
      return result({ error:error.message, operationId:error.operationId,
        ...(error.operationId ? {status:'outcome_unknown', instruction:'Query get_revit_operation_result before retrying.'} : {}) }, true);
    }
  });
  const dispatch = (command, args) => {
    if (command === 'preview') {
      const classified = new Set();
      const assigned = new Set();
      for (const change of args.edits) {
        if (change.slot) {
          if (classified.has(change.unique_id) || assigned.has(change.unique_id) ||
              [change.property,change.property_set,change.value].some(x=>x !== undefined))
            throw new Error('Classify each element once and rescan before assigning its fields.');
          classified.add(change.unique_id);
        } else {
          if (classified.has(change.unique_id) || !change.property_set || !change.property || !change.value?.trim())
            throw new Error('Rescan after classification, then specify property_set, property and value.');
          assigned.add(change.unique_id);
        }
      }
    }
    const expected = args.binding ?? args;
    const {pid, session} = expected;
    return broker.sendCommand('automation_hifc', { ...args, command, pid, session }, expected);
  };
  const command = (name, operation, title, schema) => tool(name, title, schema, args => dispatch(operation, args));
  tool('revit_list_sessions', 'List registered Revit sessions without starting Revit. Only the managed worker supports model commands.',
    {}, async () => ({sessions:await broker.listSessions()}));
  command('revit_bind_document', 'bind', 'Bind the active saved managed RVT by PID, session, absolute path and ProjectInformation UniqueId. Use the returned binding on later calls.', target);
  command('hifc_get_capabilities','capabilities','Read the loaded H-IFC version, model scope, rules and supported actions.',identity);
  command('hifc_get_contract','contract','Read current fields, physical GUIDs, choices, compute gates and IFC routing.',
    {...identity, profile:profiles, kind:kind.or(z.literal('全部')), include_choices:z.boolean().optional()});
  command('hifc_scan_model','scan','Read a complete model scan and a page of carrier details. Use the returned scan_id for previews.',
    {...bound, kind, profile:profiles, ...page, scan_id:z.string().optional()});
  command('hifc_get_missing_fields','missing','Read unresolved inputs with choices, source IDs and BlocksExport in a specific scan.',
    {...bound, scan_id:z.string().min(1), ...page});
  command('hifc_preview_changes','preview','Preview targeted classification or instance values. Only an explicit include_automatic request enables project-wide inferred changes.',
    {...bound, scan_id:z.string().min(1), edits:z.array(edit).max(5000), include_automatic:z.boolean().optional()});
  command('hifc_apply_changes','apply','Apply the exact, reviewed, single-use preview to the bound document. Saving is a separate explicit option.',
    {...bound, preview_id:z.string().min(1), confirm:z.literal(true), save:z.boolean().optional()});
  command('hifc_building_statistics','building_statistics','Building area statistics, independent factors and review items.',
    {...bound, ...page});
  command('hifc_site_statistics','site_statistics','Site quantities and green rates. Loaded links are opt-in.',
    {...bound, include_links:z.boolean().optional(), ...page});
  command('hifc_import_workbook','import_workbook','Preview workbook import, floor scope, conflicts and proposed writes. No changes until hifc_apply_changes.',
    {...bound, scan_id:z.string().min(1), workbook:z.string().min(1), sheet:z.string().optional(),
      building_uid:z.string().min(1).optional(), level_mappings:z.record(z.string()).optional(), selected_cells:z.array(z.string().min(1)).optional()});
  command('hifc_export_workbook','export_workbook','Create a blank information form from the current model at a new absolute .xlsx path.',
    {...bound, output:z.string().min(1)});
  command('hifc_export_ifc','export_ifc','Review and export the whole bound project through H-IFC at a new absolute .ifc path, returning the receipt.',
    {...bound, output:z.string().min(1)});
  command('hifc_verify_ifc','verify_ifc','Read back the IFC and its exact H-IFC receipt for this document.',
    {...bound, ifc:z.string().min(1), receipt:z.string().min(1)});
  command('hifc_sync_status','sync_status','Read the latest local export and synchronization status for this model. Does not upload or calculate.',
    bound);
}
