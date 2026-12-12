// Public synthetic test run only. Never use this log transport for private ledgers.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {verifyEvidence} from '../audit/evidence.mjs';
const dir=process.argv[2];
const evidence=JSON.parse(await readFile(join(dir,'evidence.json'),'utf8'));
const receipt=JSON.parse(await readFile(join(dir,'receipt.json'),'utf8'));
const state=verifyEvidence(evidence,receipt);
const sha=process.env.GITHUB_SHA; // PR merge SHA is not the candidate identity.
const candidate=process.env.EXPECTED_SHA;
if(!/^[a-f0-9]{40}$/.test(candidate??''))throw Error('missing exact candidate identity');
const payload=Buffer.from(JSON.stringify({candidate,runId:process.env.GITHUB_RUN_ID,runAttempt:process.env.GITHUB_RUN_ATTEMPT,evidence,receipt}));
console.log('PILOT_EVIDENCE_OK sequence='+state.sequence+' head='+state.head+' sha256='+createHash('sha256').update(payload).digest('hex'));
console.log('PILOT_EVIDENCE_GZIP '+gzipSync(payload).toString('base64'));
