import readline from 'node:readline';
import { Writable } from 'node:stream';
import bcrypt from 'bcrypt';

let muted = false;
const output = new Writable({
  write(chunk, encoding, done) {
    if (!muted) process.stdout.write(chunk, encoding);
    done();
  },
});
const reader = readline.createInterface({ input: process.stdin, output, terminal: true });

reader.question('رمز ادمین را وارد کن: ', async (password) => {
  reader.close();
  process.stdout.write('\n');
  const size = Buffer.byteLength(password, 'utf8');
  if (size < 1 || size > 72) {
    console.error('رمز باید بین ۱ تا ۷۲ بایت UTF-8 باشد.');
    process.exit(1);
  }
  console.log(await bcrypt.hash(password, 12));
});
muted = true;
