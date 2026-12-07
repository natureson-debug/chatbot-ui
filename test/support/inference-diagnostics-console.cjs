'use strict';
const { logInferenceFailure } = require('../../core/inference-diagnostics');
const requestId = '4a5b6c7d-8e9f-4012-8abc-1234567890ab';
const cases = [
 {stage:'credential_resolution',errorCode:'PROVIDER_CREDENTIAL_RESOLUTION_FAILED'},
 {stage:'transport',errorCode:'PROVIDER_TRANSPORT_FAILED'},
 {stage:'upstream_http',httpStatus:503,errorCode:'PROVIDER_UPSTREAM_HTTP_REJECTED'},
 {stage:'streaming',errorCode:'PROVIDER_STREAM_FAILED'},
 {stage:'application',errorCode:'UNEXPECTED_APPLICATION_EXCEPTION'}
];
for (const diagnostic of cases) {
 const error = diagnostic.errorCode === 'UNEXPECTED_APPLICATION_EXCEPTION'
  ? new TypeError('synthetic private prompt C:\\secret\\credential.txt Bearer synthetic-token')
  : Error('synthetic private prompt C:\\secret\\credential.txt Bearer synthetic-token');
 if (diagnostic.errorCode !== 'UNEXPECTED_APPLICATION_EXCEPTION') error.code = diagnostic.errorCode;
 else error.code = 'ERR_INVALID_ARG_TYPE';
 logInferenceFailure({providerId:'fixture-provider',requestId,error,diagnostic});
}
