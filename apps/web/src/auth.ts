import NextAuth, { type NextAuthConfig } from 'next-auth';
import GitHub from 'next-auth/providers/github';
import { isAllowedLogin } from '@/lib/allowed-login';
import { accountClaims, admitSignIn, githubAccount } from '@/lib/sign-in';

export const AUTH_MODE = (process.env.AUTH_MODE ?? 'none') as 'none' | 'github';
export const ALLOWED_GITHUB_LOGIN = process.env.ALLOWED_GITHUB_LOGIN ?? '';
export const githubConfigured = Boolean(process.env.AUTH_GITHUB_ID && process.env.AUTH_GITHUB_SECRET);

// Moved to @/lib/allowed-login (S2.3c); re-exported so any old import of it from here keeps working.
export { isAllowedLogin };

/** The claims copied from the token to `session.user`, where the proxy and requireViewer read them. */
const SESSION_CLAIMS = ['uid', 'role', 'sv', 'login'] as const;

const config: NextAuthConfig = {
  trustHost: true,
  session: { strategy: 'jwt', maxAge: 30 * 24 * 60 * 60 },
  providers: [GitHub],
  callbacks: {
    async signIn({ account, profile }) {
      const who = account?.provider === 'github' ? githubAccount(profile) : null;
      return who ? (await admitSignIn(who)).ok : false;
    },
    async jwt({ token, account, profile }) {
      if (account) {
        // Signing in: the account the signIn callback admitted, found again by the provider's stable id.
        const who = account.provider === 'github' ? githubAccount(profile) : null;
        const claims = who ? await accountClaims(who.provider, who.accountId) : null;
        return who && claims ? { ...token, ...claims, login: who.login } : null;
      }
      // A token from before accounts has no uid: it is dropped (signed out), never upgraded by its login.
      return typeof token.uid === 'string' ? token : null;
    },
    session({ session, token }) {
      const user = session.user as unknown as Record<string, unknown>;
      for (const claim of SESSION_CLAIMS) if (token[claim] !== undefined) user[claim] = token[claim];
      return session;
    },
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(config);
