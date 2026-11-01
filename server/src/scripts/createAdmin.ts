// Create (or promote) an admin account. Run ON THE SERVER from the repo root:
//
//   npm run create-admin -- --email you@example.com [--name "Your Name"]
//
// Prompts for the password (hidden). For non-interactive use, set
// DQ_ADMIN_PASSWORD instead. If the email already exists, that account is made
// an active admin and its password is replaced. Uses the same DATA_DIR default
// as the server, and is safe to run while the server is up (SQLite WAL).
import readline from 'readline';
import { displayName as nameSchema, email as emailSchema, password as passwordSchema, PASSWORD_MIN } from '../../../shared/schemas/auth';
import { dataDir, openDb } from '../db';
import { audit, usersRepo } from '../db/users';
import { hashPassword } from '../auth/password';
import { sessionsRepo } from '../auth/sessions';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    let muted = false;
    out._writeToOutput = (s: string) => {
      if (!muted) out.output.write(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

function die(msg: string): never {
  console.error(`create-admin: ${msg}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const email = emailSchema.safeParse(arg('email') ?? '');
  if (!email.success) die('pass a valid --email');

  let password = process.env.DQ_ADMIN_PASSWORD;
  if (!password) {
    if (!process.stdin.isTTY) die('no TTY: set DQ_ADMIN_PASSWORD');
    password = await promptHidden(`Password for ${email.data} (min ${PASSWORD_MIN} chars): `);
    const again = await promptHidden('Repeat password: ');
    if (password !== again) die('passwords do not match');
  }
  if (!passwordSchema.safeParse(password).success) die(`password must be ${PASSWORD_MIN}–200 characters`);

  const db = openDb();
  const users = usersRepo(db);
  const hash = await hashPassword(password);
  const existing = users.findByEmail(email.data);

  if (existing) {
    users.setRole(existing.id, 'admin');
    users.setStatus(existing.id, 'active');
    users.setPassword(existing.id, hash, false);
    sessionsRepo(db).revokeAllForUser(existing.id);
    audit(db, null, 'cli.promote_admin', { type: 'user', id: existing.id });
    console.log(`Promoted ${email.data} to admin (password replaced, sessions logged out).`);
  } else {
    const name = nameSchema.safeParse(arg('name') ?? email.data.split('@')[0]);
    if (!name.success) die('invalid --name');
    const user = users.create({ email: email.data, displayName: name.data, passwordHash: hash, role: 'admin', status: 'active' });
    audit(db, null, 'cli.create_admin', { type: 'user', id: user.id });
    console.log(`Created admin ${email.data}.`);
  }
  console.log(`Database: ${dataDir()}`);
  db.close();
}

void main();
