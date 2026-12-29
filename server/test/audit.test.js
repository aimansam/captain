import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAudit } from '../src/catalog/audit.js';

test('Activity cells that look like formulas are plain text in a spreadsheet', () => {
  const list = () => [{ at: 0, kind: 'container', target: '=HYPERLINK("http://x","y")', project: '+1', status: 'done', detail: '@x', error: '-2', by: 'sam' }];
  const csv = createAudit({ actionLog: { list, max: 10 } }).securityAuditCsv();
  assert.equal(csv.split('\r\n')[1], '1970-01-01T00:00:00.000Z,container,"\'=HYPERLINK(""http://x"",""y"")",\'+1,done,,,\'@x,\'-2,sam');
});
