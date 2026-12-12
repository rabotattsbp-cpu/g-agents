import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import {execFileSync} from "node:child_process";
import {assessPilotIntegration,verifyHistoricalAudit,PINS} from "../src/pilot-integration-ac07.mjs";
const root=resolve(process.argv[2]);
assert.equal(execFileSync("git",["-C",root,"rev-parse","HEAD"],{encoding:"utf8"}).trim(),PINS.auditSha);
const {verifyEvidence}=await import(pathToFileURL(resolve(root,"audit/evidence.mjs")).href);
const bundle=JSON.parse(readFileSync(new URL("../fixtures/ac07-integration-evidence.json",import.meta.url),"utf8"));
const result=assessPilotIntegration({bundle,verifyEvidence});
// The separately pinned hash comes from the historical CI evidence line, not
// from the bundle. This is not an external production trust anchor.
assert.equal(result.releaseAllowed,false);
assert.throws(()=>verifyHistoricalAudit({...bundle.audit,verifiedOutput:bundle.audit.verifiedOutput+"forged"},verifyEvidence));
console.log("AC07_HISTORICAL_COMPATIBILITY "+JSON.stringify(result));
