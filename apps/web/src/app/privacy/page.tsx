import type { Metadata } from 'next';
import s from './privacy.module.css';

// Built once, without a request: a signed-out visitor gets no stored settings with the page.
export const dynamic = 'force-static';

export const metadata: Metadata = { title: 'Privacy' };

export default function PrivacyPage() {
  return (
    <main className={s.wrap}>
      <h1>Privacy</h1>
      <p>
        This page says what this Quire server keeps about you, who can see it and what happens when you delete
        it. The &ldquo;admin&rdquo; is the person who runs the server.
      </p>

      <section>
        <h2>What Quire stores</h2>
        <ul>
          <li>
            Your account: what your sign-in provider (for example GitHub) says about you, such as your account
            ID, name, email address and picture.
          </li>
          <li>
            What you put in or make here: projects, files, notes, annotations, chats, tests, homework,
            experiment results and settings.
          </li>
          <li>Access you set up: connected devices, API keys and AI provider keys. AI keys are encrypted.</li>
          <li>Records of AI use (which model, how much, estimated cost) and of account events.</li>
          <li>Error and activity logs from your browser, when debug logging is turned on.</li>
        </ul>
        <p>
          Your browser keeps a sign-in cookie and a few display choices. Quire has no advertising and no
          third-party analytics.
        </p>
      </section>

      <section>
        <h2>Who can see it</h2>
        <p>Other users cannot see your projects.</p>
        <p>
          The admin pages show your account details, storage use, activity counts, AI spend and account
          events. They do not show your content or your keys.
        </p>
        <p>
          The admin also runs the server and has direct access to the database and files, to operate, repair
          and back it up. That means the admin is technically able to read anything stored here, including
          decrypting saved AI keys. Do not put anything here that the admin must never be able to read.
        </p>
        <p>
          Apps and AI assistants that you connect with a key or a paired device can read what that connection
          allows until you remove it.
        </p>
      </section>

      <section>
        <h2>Your AI provider</h2>
        <p>
          You bring your own AI. When you use an AI feature, or when your files are indexed for search, your
          prompts and the relevant parts of your documents, notes and chats are sent to the provider you
          chose. That provider&rsquo;s terms and privacy policy apply to them, and it bills you directly.
          Quire does not control what the provider keeps.
        </p>
      </section>

      <section>
        <h2>Other services</h2>
        <ul>
          <li>Traffic to the server passes through Cloudflare.</li>
          <li>Backups are copied to an off-site storage service (Backblaze B2).</li>
          <li>Notifications in the mobile app are delivered through Google&rsquo;s push service.</li>
          <li>If you connect another service, such as Google Drive, Quire exchanges data with it.</li>
        </ul>
      </section>

      <section>
        <h2>Limits</h2>
        <p>Default limits per account, which the admin can change:</p>
        <ul>
          <li>1 GB of stored files, and 1 GB of uploads per day.</li>
          <li>30 chat questions per 10 minutes, and 10 summaries or tests per hour.</li>
        </ul>
        <p>Uploads pause for everyone when the server is nearly out of disk space.</p>
      </section>

      <section>
        <h2>Deleting and backups</h2>
        <p>
          Deleting a project or your account removes it from the live server at once. Records of AI use are
          kept without your name on them, and so is the record of account events.
        </p>
        <p>Copies in backups last longer:</p>
        <ul>
          <li>Database backups on the server are deleted after 14 days.</li>
          <li>
            A few safety copies taken just before an upgrade stay on the server until newer ones replace them,
            so they can be older than that.
          </li>
          <li>
            The off-site copy keeps database backups, and files you deleted or replaced, for up to one year,
            then deletes them permanently.
          </li>
        </ul>
        <p>
          So what you delete leaves the live system at once and is fully gone from the server&rsquo;s nightly
          backups and the off-site copy within a year. The safety copies above are the exception.
        </p>
      </section>

      <p>
        <a href="/">Go to Quire</a>
      </p>
    </main>
  );
}
