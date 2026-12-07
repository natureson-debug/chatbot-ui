'use strict';
const path = require('node:path');

const stages = new Set(['credential_resolution', 'transport', 'upstream_http', 'streaming', 'application']);
const exceptionTypes = new Set(['Error','TypeError','RangeError','ReferenceError','SyntaxError','URIError','EvalError','AggregateError','AbortError']);
const technicalCodes = new Set([
 'ERR_INVALID_ARG_TYPE','ERR_INVALID_STATE','ERR_STREAM_PREMATURE_CLOSE','ERR_INVALID_RETURN_VALUE',
 'ERR_OUT_OF_RANGE','ERR_HTTP_HEADERS_SENT','ERR_HTTP_INVALID_HEADER_VALUE','ERR_INVALID_CHAR',
 'ERR_STREAM_DESTROYED','ECONNRESET','EPIPE','ETIMEDOUT','ECONNREFUSED',
 'PROVIDER_CREDENTIAL_RESOLUTION_FAILED','PROVIDER_TRANSPORT_FAILED',
 'PROVIDER_UPSTREAM_HTTP_REJECTED','PROVIDER_STREAM_FAILED'
]);
const failureCodes = new Map([
 ['PROVIDER_CREDENTIAL_RESOLUTION_FAILED', 'credential_resolution'],
 ['PROVIDER_TRANSPORT_FAILED', 'transport'],
 ['PROVIDER_UPSTREAM_HTTP_REJECTED', 'upstream_http'],
 ['PROVIDER_STREAM_FAILED', 'streaming']
]);

function safeHttpStatus(value) {
 return Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;
}

function repositoryFrame(line) {
 const match = String(line).match(/^\s*at\s+(?:.*\s+\()?(.+):(\d+):(\d+)\)?\s*$/);
 if (!match) return null;
 let filename = match[1];
 if (filename.startsWith('file://')) {
  try { filename = require('node:url').fileURLToPath(filename); } catch { return null; }
 }
 if (!path.isAbsolute(filename)) return null;
 const relative = path.relative(path.resolve(__dirname, '..'), filename);
 if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
 return { file:relative.split(path.sep).join('/'), line:Number(match[2]), column:Number(match[3]) };
}

function safeStackFrames(error) {
 if (typeof error?.stack !== 'string') return [];
 return error.stack.slice(0, 12000).split(/\r?\n/).map(repositoryFrame).filter(Boolean).slice(0, 6);
}

function diagnosticFor({ providerId, requestId, error, diagnostic } = {}) {
 const knownErrorCode = failureCodes.has(error?.code) ? error.code : null;
 const knownDiagnosticCode = failureCodes.has(diagnostic?.errorCode) ? diagnostic.errorCode : null;
 const errorCode = knownDiagnosticCode || knownErrorCode || 'UNEXPECTED_APPLICATION_EXCEPTION';
 const stage = stages.has(diagnostic?.stage) ? diagnostic.stage : knownErrorCode ? failureCodes.get(knownErrorCode) : 'application';
 const record = {
  providerId: typeof providerId === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(providerId) ? providerId : 'unknown',
  requestId: typeof requestId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId) ? requestId : 'unknown',
  stage,
  errorCode
 };
 const httpStatus = safeHttpStatus(diagnostic?.httpStatus);
 if (httpStatus !== undefined) record.httpStatus = httpStatus;
 const exceptionType = typeof error?.name === 'string' && exceptionTypes.has(error.name) ? error.name : 'Error';
 record.exceptionType = exceptionType;
 if (typeof error?.code === 'string' && technicalCodes.has(error.code)) record.technicalErrorCode = error.code;
 const stackFrames = safeStackFrames(error);
 if (stackFrames.length) {
  record.sourceFile = stackFrames[0].file;
  record.sourceLine = stackFrames[0].line;
  record.sourceColumn = stackFrames[0].column;
  record.stackFrames = stackFrames;
 }
 return record;
}

function logInferenceFailure(context) {
 // Never include exception messages, stacks, response bodies, prompts or headers.
 console.error('INFERENCE_REQUEST_FAILED', JSON.stringify(diagnosticFor(context)));
}

module.exports = { diagnosticFor, logInferenceFailure };
