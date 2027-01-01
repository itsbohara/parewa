// For tests: a stand-in for another mail server, on this machine. It takes what it is given
// and passes nothing on. Addresses starting "later" are put off, "never" are refused.
import { createServer } from 'node:net';

export function startRelay(port) {
  const taken = [];
  const server = createServer((socket) => {
    let buffer = '';
    let data = null;
    let to = [];
    const say = (line) => socket.write(`${line}\r\n`);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data !== null) {
          if (line !== '.') data += `${line}\r\n`;
          else {
            taken.push({ to, data });
            data = null;
            to = [];
            say('250 2.0.0 taken');
          }
        } else if (/^(EHLO|HELO)/i.test(line)) say('250 stand-in.example.test');
        else if (/^RCPT TO:<later/i.test(line)) say('451 4.3.0 try again later');
        else if (/^RCPT TO:<never/i.test(line)) say('550 5.1.1 no such mailbox');
        else if (/^RCPT TO:/i.test(line)) {
          to.push(line.slice(9).replace(/>.*/, ''));
          say('250 2.1.5 ok');
        } else if (/^DATA/i.test(line)) {
          data = '';
          say('354 go ahead');
        } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else say('250 ok');
      }
    });
    say('220 stand-in.example.test ESMTP');
  });
  return new Promise((done, fail) => {
    server.once('error', fail).listen(port, '127.0.0.1', () => done({ taken, close: () => new Promise((closed) => server.close(closed)) }));
  });
}
