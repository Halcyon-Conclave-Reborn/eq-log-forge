// The Windows clipper (EQLogClipper.exe, built in Release) driven as a raider would, for the e2e checks that compare the
// web's zips with it (send.cjs, raidpages.cjs), and a zip reader to say where two zips differ.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const clipperExe = path.join(__dirname, '..', '..', 'Clipper', 'bin', 'Release', 'net10.0', 'EQLogClipper.exe');

function unzip(file) {
  const raw = fs.readFileSync(file);
  let end = raw.length - 22;
  while (raw.readUInt32LE(end) !== 0x06054b50) end--;
  const entries = new Map();
  for (let at = raw.readUInt32LE(end + 16), i = 0; i < raw.readUInt16LE(end + 10); i++) {
    const nameLength = raw.readUInt16LE(at + 28);
    const name = raw.toString('utf8', at + 46, at + 46 + nameLength);
    const local = raw.readUInt32LE(at + 42);
    const start = local + 30 + raw.readUInt16LE(local + 26) + raw.readUInt16LE(local + 28);
    const data = raw.subarray(start, start + raw.readUInt32LE(at + 20));
    entries.set(name, raw.readUInt16LE(at + 10) === 0 ? Buffer.from(data) : zlib.inflateRawSync(data));
    at += 46 + nameLength + raw.readUInt16LE(at + 30) + raw.readUInt16LE(at + 32);
  }
  return entries;
}

// The clipper's listing lines ("  2) ...") since the last header, and the number of the first one that matches.
function choice(text, header, match) {
  const lines = text.slice(text.lastIndexOf(header)).split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s+(\d+)\) (.*)$/.exec(line);
    if (m && match(m[2])) return m[1];
  }
  throw new Error(`The clipper didn't list a matching line after "${header}":\n${lines.join('\n')}`);
}

// Runs EQLogClipper.exe on the inputs and answers its questions as a raider would.
function clipper(inputs, folder, { main, identity = null, raidLine = null }) {
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  return new Promise((resolve, reject) => {
    const child = spawn(clipperExe, [...inputs, '--out', folder], { stdio: ['pipe', 'pipe', 'inherit'] });
    let text = '';
    let answered = 0;
    const prompts = [
      [/Which character\? \[1-\d+, Enter for 1\]: $/, () => choice(text, 'Character logs', main)],
      [/Which character wrote .+\? $/, () => identity.character],
      [/Server \[teek\]: $/, () => identity.server],
      [/Which raid\? \[1-\d+, Enter for 1\]: $/, () => raidLine ? choice(text, 'Raids, newest first', raidLine) : ''],
      [/Add them to the same zip\? .*: $/, () => ''],
      [/Press Enter to close\.$/, () => '']
    ];
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      text += chunk;
      if (text.length === answered) return;
      const line = text.slice(text.lastIndexOf('\n') + 1);
      if (/Drag your EverQuest Logs folder/.test(line)) {
        child.kill();
        reject(new Error(`The clipper found no logs in ${inputs.join(', ')}`));
        return;
      }
      for (const [prompt, reply] of prompts) {
        if (!prompt.test(line)) continue;
        answered = text.length;
        try {
          const value = reply();
          text += `${value}\n`;
          answered = text.length;
          child.stdin.write(`${value}\r\n`);
          if (/Press Enter/.test(line)) child.stdin.end();
        } catch (error) {
          child.kill();
          reject(error);
        }
        return;
      }
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      const zip = fs.readdirSync(folder).find((name) => name.endsWith('.zip'));
      if (code !== 0 || !zip) reject(new Error(`The clipper failed (${code}):\n${text}`));
      else resolve({ text, zip: path.join(folder, zip) });
    });
  });
}

// The clipper's listing line for a raid given as the config's "send" section has it: day "Mar 12", time "20:05".
const raidLine = ({ day, time }) => (line) => {
  const [month, date] = day.split(' ');
  return line.includes(`${month} ${date.padStart(2, '0')}  ${time} -`);
};

module.exports = { clipper, unzip, choice, raidLine };
