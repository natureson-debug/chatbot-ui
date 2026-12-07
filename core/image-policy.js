'use strict';

// Image ingestion is an application feature. Model and provider eligibility is
// checked later, when the image is submitted for inference.
function enabled(env=process.env){
 const value=env.CHATBOT_IMAGE_INPUT_ENABLED;
 if(value===undefined)return true;
 if(value==='1'||value==='true')return true;
 if(value==='0'||value==='false')return false;
 return false;
}
module.exports={enabled};
