import NextAuth, { type NextAuthConfig } from 'next-auth';
import GitHub from 'next-auth/providers/github';
import { isAllowedLogin } from '@/lib/allowed-login';

export const AUTH_MODE = (process.env.AUTH_MODE ?? 'none') as 'none' | 'github';
export const ALLOWED_GITHUB_LOGIN = process.env.ALLOWED_GITHUB_LOGIN ?? '';
export const githubConfigured = Boolean(process.env.AUTH_GITHUB_ID && process.env.AUTH_GITHUB_SECRET);

// Moved to @/lib/allowed-login (S2.3c); re-exported so any old import of it from here keeps working.
export { isAllowedLogin };

const config: NextAuthConfig = {
  trustHost: true,
  session: { strategy: 'jwt', maxAge: 30 * 24 * 60 * 60 },
  providers: [GitHub],
  callbacks: {
    signIn({ profile }) {
      return isAllowedLogin(profile?.login, ALLOWED_GITHUB_LOGIN);
    },
    jwt({ token, profile }) {
      if (profile?.login) token.login = profile.login;
      return token;
    },
    session({ session, token }) {
      if (typeof token.login === 'string') (session.user as { login?: string }).login = token.login;
      return session;
    },
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(config);
