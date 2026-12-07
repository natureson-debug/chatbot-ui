'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');

test('synthetic failures produce actionable sanitized console lines', () => {
 const child = path.join(__dirname, 'support', 'inference-diagnostics-console.cjs');
 const result = spawnSync(process.execPath, [child], {encoding:'utf8', timeout:5000});
 assert.equal(result.status, 0, result.stderr);
 assert.equal(result.stdout, '');
 const lines = result.stderr.trim().split(/\r?\n/);
 assert.equal(lines.length, 5);
 const expected = [
  ['credential_resolution','PROVIDER_CREDENTIAL_RESOLUTION_FAILED',null],
  ['transport','PROVIDER_TRANSPORT_FAILED',null],
  ['upstream_http','PROVIDER_UPSTREAM_HTTP_REJECTED',503],
  ['streaming','PROVIDER_STREAM_FAILED',null],
  ['application','UNEXPECTED_APPLICATION_EXCEPTION',null]
 ];
 lines.forEach((line,index) => {
  const match = line.match(/^INFERENCE_REQUEST_FAILED (\{.*\})$/);
  assert.ok(match, `unexpected console line: ${line}`);
  const record = JSON.parse(match[1]);
  const [stage,errorCode,httpStatus] = expected[index];
  assert.equal(record.providerId, 'fixture-provider');
  assert.equal(record.requestId, '4a5b6c7d-8e9f-4012-8abc-1234567890ab');
  assert.equal(record.stage, stage);
  assert.equal(record.errorCode, errorCode);
  assert.ok(['Error','TypeError'].includes(record.exceptionType));
  if (httpStatus === null) assert.equal('httpStatus' in record, false);
  else assert.equal(record.httpStatus, httpStatus);
  if (index === 4) {
   assert.equal(record.exceptionType, 'TypeError');
   assert.equal(record.technicalErrorCode, 'ERR_INVALID_ARG_TYPE');
   assert.equal(record.sourceFile, 'test/support/inference-diagnostics-console.cjs');
   assert.ok(Number.isInteger(record.sourceLine) && record.sourceLine > 0);
   assert.ok(Number.isInteger(record.sourceColumn) && record.sourceColumn > 0);
   assert.ok(Array.isArray(record.stackFrames) && record.stackFrames.length > 0);
   for (const frame of record.stackFrames) {
    assert.equal(typeof frame.file, 'string');
    assert.ok(!frame.file.includes('..'));
    assert.ok(Number.isInteger(frame.line) && Number.isInteger(frame.column));
   }
  }
 });
 assert.doesNotMatch(result.stderr, /synthetic private prompt|credential\.txt|synthetic-token|Bearer/);
});

test('diagnostic normalization rejects unsafe metadata and unknown error codes', () => {
 const {diagnosticFor} = require('../core/inference-diagnostics');
 assert.deepEqual(diagnosticFor({providerId:'bad id',requestId:'bad',error:{code:'C:\\secret'},diagnostic:{stage:'other',httpStatus:999}}), {
  providerId:'unknown',requestId:'unknown',stage:'application',errorCode:'UNEXPECTED_APPLICATION_EXCEPTION',exceptionType:'Error'
 });
});
