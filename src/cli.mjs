import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { audit } from './audit.mjs';

const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== 'check') {
  console.error('Usage: node src/cli.mjs check <trace.jsonl|->');
  process.exitCode = 2;
} else {
  const input = args[1] === '-' ? process.stdin : createReadStream(args[1], { encoding: 'utf8' });
  try {
    const result = await audit(createInterface({ input, crlfDelay: Infinity }));
    console.log(JSON.stringify(result, null, 2));
    if (result.diagnostics.some(item => item.code.startsWith('TRACE_') || item.code === 'V2_REQUIRED')
        || result.resumes.some(resume => resume.resumeStatus === 'trace-ended')
        || result.unansweredPrompts.some(prompt => prompt.reason === 'trace-ended')) process.exitCode = 2;
    else if (result.diagnostics.length > 0) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
