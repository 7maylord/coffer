"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import {
  getAccessToken,
  getIdentityToken,
  PrivyProvider,
  useLogin,
  useLogout,
  usePrivy,
  useWallets,
  type ConnectedWallet,
  type EIP1193Provider,
} from "@privy-io/react-auth";
import { celo, celoSepolia } from "viem/chains";
import {
  ApiError,
  cofferApi,
  type CreateOrganizationInput,
  type Organization,
  type SessionPrincipal,
} from "@/lib/coffer-api";

type AuthStatus =
  | "loading"
  | "anonymous"
  | "authenticating"
  | "authenticated"
  | "unavailable";

type PrivyAdapter = {
  authenticated: boolean;
  ready: boolean;
  login: () => void;
  logout: () => Promise<void>;
  wallets: ConnectedWallet[];
};

type AuthContextValue = {
  status: AuthStatus;
  session: SessionPrincipal | null;
  organizations: Organization[];
  currentOrganization: Organization | null;
  error: string;
  privyConfigured: boolean;
  selectOrganization: (id: string) => void;
  signInWithPrivy: () => void;
  createOrganization: (input: CreateOrganizationInput) => Promise<void>;
  acceptInvitation: (token: string) => Promise<void>;
  /** EIP-1193 provider of the signed-in user's own Privy-linked wallet. */
  sessionWallet: () => Promise<EIP1193Provider>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "UNAVAILABLE")
      return "Coffer could not reach its API. Check that the backend is running.";
    if (error.code === "INVALID_RESPONSE")
      return "The API returned data Coffer could not verify.";
    if (error.code === "FORBIDDEN")
      return "Your account is not allowed to perform that action.";
    if (error.code === "CONFLICT")
      return "That email or wallet already belongs to another Coffer account.";
    if (error.code === "UNAUTHORIZED")
      return "Your sign-in is no longer valid. Please sign in again.";
  }
  return "Coffer could not verify your session. Check that the API is running, then try again.";
}

function AuthProviderInner({
  children,
  privy,
}: PropsWithChildren<{ privy?: PrivyAdapter }>) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [session, setSession] = useState<SessionPrincipal | null>(null);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [currentOrganization, setCurrentOrganization] =
    useState<Organization | null>(null);
  const [error, setError] = useState("");
  // One automatic exchange per Privy login; a failure waits for a click.
  const exchangeTried = useRef(false);

  const applyAuthenticatedState = useCallback(
    (nextSession: SessionPrincipal, nextOrganizations: Organization[]) => {
      const selectedId = localStorage.getItem("coffer_organization_id");
      const selected =
        nextOrganizations.find(
          (organization) => organization.id === selectedId,
        ) ??
        nextOrganizations[0] ??
        null;
      if (selected) localStorage.setItem("coffer_organization_id", selected.id);
      else localStorage.removeItem("coffer_organization_id");
      setSession(nextSession);
      setOrganizations(nextOrganizations);
      setCurrentOrganization(selected);
      setStatus("authenticated");
      setError("");
    },
    [],
  );

  const refresh = useCallback(async () => {
    try {
      const nextSession = await cofferApi.session();
      const nextOrganizations = await cofferApi.organizations();
      applyAuthenticatedState(nextSession, nextOrganizations);
    } catch (caught) {
      setSession(null);
      setOrganizations([]);
      setCurrentOrganization(null);
      if (caught instanceof ApiError && caught.code === "UNAUTHORIZED") {
        setStatus("anonymous");
        setError("");
      } else {
        setStatus("unavailable");
        setError(errorMessage(caught));
      }
    }
  }, [applyAuthenticatedState]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  useEffect(() => {
    const revalidate = () => {
      if (document.visibilityState === "visible" && status === "authenticated")
        void refresh();
    };
    window.addEventListener("focus", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      window.removeEventListener("focus", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [refresh, status]);

  const exchangePrivyTokens = useCallback(async () => {
    setStatus("authenticating");
    setError("");
    try {
      const [accessToken, identityToken] = await Promise.all([
        getAccessToken(),
        getIdentityToken(),
      ]);
      if (!accessToken || !identityToken)
        throw new Error("Privy returned no identity token.");
      await cofferApi.privySession({ accessToken, identityToken });
      await refresh();
    } catch (caught) {
      setStatus("anonymous");
      setError(
        caught instanceof ApiError
          ? errorMessage(caught)
          : "Privy sign-in did not finish. Please try again.",
      );
    }
  }, [refresh]);

  useEffect(() => {
    if (!privy?.authenticated) exchangeTried.current = false;
    else if (status === "anonymous" && !exchangeTried.current) {
      exchangeTried.current = true;
      const timer = window.setTimeout(() => void exchangePrivyTokens(), 0);
      return () => window.clearTimeout(timer);
    }
  }, [exchangePrivyTokens, privy?.authenticated, status]);

  const signInWithPrivy = useCallback(() => {
    if (!privy?.ready) return;
    if (privy.authenticated) void exchangePrivyTokens();
    else privy.login();
  }, [exchangePrivyTokens, privy]);

  const createOrganization = useCallback(
    async (input: CreateOrganizationInput) => {
      setError("");
      try {
        const organization = await cofferApi.createOrganization(input);
        await refresh();
        localStorage.setItem("coffer_organization_id", organization.id);
        setCurrentOrganization(organization);
      } catch (caught) {
        setError(errorMessage(caught));
        throw caught;
      }
    },
    [refresh],
  );

  const acceptInvitation = useCallback(
    async (token: string) => {
      setError("");
      try {
        const accepted = await cofferApi.acceptInvitation(token);
        localStorage.setItem("coffer_organization_id", accepted.organizationId);
        await refresh();
      } catch (caught) {
        setError(errorMessage(caught));
        throw caught;
      }
    },
    [refresh],
  );

  const sessionWallet = useCallback(async () => {
    const allowed = new Set(
      session?.wallets
        .filter((wallet) => wallet.network === "eip155")
        .map((wallet) => wallet.accountId) ?? [],
    );
    const wallet = privy?.wallets.find((candidate) =>
      allowed.has(candidate.address.toLowerCase()),
    );
    if (!wallet)
      throw new Error("Your signed-in wallet is not connected. Sign in again.");
    return wallet.getEthereumProvider();
  }, [privy, session]);

  const logout = useCallback(async () => {
    setError("");
    try {
      await cofferApi.logout();
    } catch (caught) {
      if (!(caught instanceof ApiError && caught.code === "UNAUTHORIZED"))
        setError(errorMessage(caught));
    }
    if (privy?.authenticated) await privy.logout().catch(() => undefined);
    localStorage.removeItem("coffer_organization_id");
    setSession(null);
    setOrganizations([]);
    setCurrentOrganization(null);
    setStatus("anonymous");
  }, [privy]);

  const selectOrganization = useCallback(
    (id: string) => {
      const selected = organizations.find(
        (organization) => organization.id === id,
      );
      if (!selected) return;
      localStorage.setItem("coffer_organization_id", selected.id);
      setCurrentOrganization(selected);
    },
    [organizations],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      session,
      organizations,
      currentOrganization,
      error,
      privyConfigured: Boolean(privy),
      selectOrganization,
      signInWithPrivy,
      createOrganization,
      acceptInvitation,
      sessionWallet,
      logout,
      refresh,
    }),
    [
      acceptInvitation,
      createOrganization,
      currentOrganization,
      error,
      logout,
      organizations,
      privy,
      refresh,
      selectOrganization,
      session,
      sessionWallet,
      signInWithPrivy,
      status,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

function PrivyAuthProvider({ children }: PropsWithChildren) {
  const { authenticated, ready } = usePrivy();
  const { login } = useLogin();
  const { logout } = useLogout();
  const { wallets } = useWallets();
  const adapter = useMemo<PrivyAdapter>(
    () => ({ authenticated, ready, login, logout, wallets }),
    [authenticated, login, logout, ready, wallets],
  );
  return <AuthProviderInner privy={adapter}>{children}</AuthProviderInner>;
}

export function AuthProviders({ children }: PropsWithChildren) {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  if (!appId) return <AuthProviderInner>{children}</AuthProviderInner>;
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ["email", "google", "github", "wallet"],
        embeddedWallets: {
          ethereum: { createOnLogin: "users-without-wallets" },
        },
        defaultChain: celoSepolia,
        supportedChains: [celoSepolia, celo],
        appearance: { theme: "light", accentColor: "#171916" },
      }}
    >
      <PrivyAuthProvider>{children}</PrivyAuthProvider>
    </PrivyProvider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProviders");
  return context;
}
