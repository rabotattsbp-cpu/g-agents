import assert from "node:assert/strict";
import {createProposalTeam} from "../src/model-team.mjs";
import {createLocalModelRunner} from "../src/model-runner.mjs";
const runner=createLocalModelRunner({maxCalls:3,maxTokens:96,contextTokens:1024,timeoutMs:90000});
for(const role of ["Director","Developer","Inspector"]){
 const p=await runner.propose(role,"Synthetic experiment: propose a short step to check a function that adds two integers. Do not claim it was executed.");
 assert.ok(p.summary.trim());assert.equal(p.kind,"untrusted-proposal");
 console.log("LIVE_MODEL "+role+" PASS; model="+p.model+"; generated="+p.generatedTokens+"; prompt="+p.promptTokens);
}
console.log("LIVE_MODEL_BUDGET "+JSON.stringify(runner.status()));

const teamRunner=createLocalModelRunner({maxCalls:3,maxTokens:96,contextTokens:1024,timeoutMs:90000});
const team=createProposalTeam({runner:teamRunner,task:"Synthetic exercise: a function should return the sum of two integers. Suggest a plan, proposed change, and independent test ideas."});
for(let i=0;i<3;i++){await team.step();const e=team.history().at(-1);assert.equal(e.event,"proposal_received");console.log("LIVE_TEAM "+e.role+" PROPOSAL_RECEIVED; generated="+e.generatedTokens+"; prompt="+e.promptTokens)}
assert.equal(team.status().state,"PROPOSALS_COMPLETE");
assert.equal(team.history().length,6);
assert.equal(teamRunner.status().attempted,3);
await assert.rejects(team.step(),/terminal/);
console.log("LIVE_TEAM_HANDOFF PASS; state="+team.status().state+"; events="+team.history().length+"; no code execution or verification verdict");
console.log("LIVE_TEAM_BUDGET "+JSON.stringify(teamRunner.status()));
