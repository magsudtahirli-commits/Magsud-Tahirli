import React, { useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  AlertCircle,
  CandlestickChart,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  LogOut,
  Mail,
  ShieldCheck,
  X,
} from 'lucide-react';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from '../lib/firebase';
import { ServerAuthError, serverLogin, serverLogout, serverSignup } from '../lib/serverAuth';
import type { AppUser } from '../types/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const FIREBASE_AUTH_PROVIDERS_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/providers`;

function isProviderDisabledError(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  return (
    code === 'auth/operation-not-allowed' ||
    code === 'auth/configuration-not-found' ||
    rawMessage.includes('PASSWORD_LOGIN_DISABLED') ||
    rawMessage.includes('OPERATION_NOT_ALLOWED')
  );
}

export async function syncUserProfileToFirestore(user: User, displayNameOverride?: string) {
  if (!user.emailVerified || !user.email) return;
  const userRef = doc(db, 'users', user.uid);
  const path = `users/${user.uid}`;
  const cleanName = (displayNameOverride || user.displayName || '').trim().slice(0, 80);
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        email: user.email.trim().slice(0, 254),
        ...(cleanName ? { displayName: cleanName } : {}),
        watchlist: ['AAPL', 'NVDA', 'TSLA'],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (cleanName && snap.data()?.displayName !== cleanName) {
      await updateDoc(userRef, {
        displayName: cleanName,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

interface FormattedAuthError {
  message: string;
  isProviderDisabled?: boolean;
  isDuplicateEmail?: boolean;
  isWrongPassword?: boolean;
  isUserNotFound?: boolean;
  showGoogleHint?: boolean;
}

function formatAuthError(err: unknown): FormattedAuthError {
  if (err instanceof ServerAuthError) {
    switch (err.code) {
      case 'EMAIL_ALREADY_IN_USE':
        return {
          isDuplicateEmail: true,
          showGoogleHint: true,
          message: err.message,
        };
      case 'WRONG_PASSWORD':
        return {
          isWrongPassword: true,
          showGoogleHint: true,
          message: err.message,
        };
      case 'USER_NOT_FOUND':
        return {
          isUserNotFound: true,
          message: err.message,
        };
      default:
        return { message: err.message };
    }
  }

  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err || '');

  if (isProviderDisabledError(err)) {
    return {
      isProviderDisabled: true,
      showGoogleHint: true,
      message:
        'Email/Password sign-in is turned off in Firebase Console right now. Try again to use your account directly, or continue with Google.',
    };
  }

  switch (code) {
    case 'auth/email-already-in-use':
      return {
        isDuplicateEmail: true,
        showGoogleHint: true,
        message:
          'This email is already registered. You cannot sign up twice with the same email — log in instead, or continue with Google if you used Google before.',
      };
    case 'auth/wrong-password':
      return {
        isWrongPassword: true,
        showGoogleHint: true,
        message: 'Wrong password for this email address. Please try again or reset your password.',
      };
    case 'auth/invalid-credential':
      return {
        isWrongPassword: true,
        showGoogleHint: true,
        message:
          'Wrong password or email address. If you originally signed up with Google, use Continue with Google instead.',
      };
    case 'auth/user-not-found':
      return {
        isUserNotFound: true,
        message: 'No account found with this email address. Switch to Sign up to create one.',
      };
    case 'auth/weak-password':
    case 'auth/missing-password':
      return { message: 'Password must be at least 6 characters long.' };
    case 'auth/password-does-not-meet-requirements':
      return {
        message:
          'Your password does not meet the required rules. Try a longer password with uppercase, lowercase, a number, and a symbol.',
      };
    case 'auth/invalid-email':
      return { message: 'Please enter a valid email address.' };
    case 'auth/too-many-requests':
      return { message: 'Too many failed attempts. Please wait a minute and try again.' };
    case 'auth/unauthorized-domain':
      return {
        message: `This domain (${typeof window !== 'undefined' ? window.location.hostname : 'current site'}) is not authorized in Firebase Authentication settings yet.`,
      };
    case 'auth/network-request-failed':
      return {
        message:
          'Network error reaching sign-in servers. Check your internet connection or disable any blocker affecting Google/Firebase.',
      };
    case 'auth/account-exists-with-different-credential':
      return {
        isDuplicateEmail: true,
        message:
          'An account already exists with this email using a different sign-in method. Please log in with that email and password.',
      };
    case 'auth/popup-closed-by-user':
      return { message: 'Google sign-in popup was closed before completing.' };
    case 'auth/popup-blocked':
      return { message: 'Popup was blocked by your browser. Please allow popups and try again.' };
    case 'auth/internal-error':
      return {
        message:
          'Sign-in hit a temporary service error. Please try again or use Continue with Google.',
      };
    default:
      return {
        message: rawMessage
          ? rawMessage.replace(/^Firebase:\s*/i, '')
          : 'Unable to complete sign-in. Please try again.',
      };
  }
}

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: AppUser | null;
  fullScreen?: boolean;
  onSignupComplete?: (displayName: string, email: string) => void;
  onServerAuthSuccess?: (user: AppUser) => void;
  onServerSignOut?: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  user,
  fullScreen = false,
  onSignupComplete,
  onServerAuthSuccess,
  onServerSignOut,
}) => {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [providerDisabled, setProviderDisabled] = useState(false);
  const [isDuplicateEmail, setIsDuplicateEmail] = useState(false);
  const [isUserNotFound, setIsUserNotFound] = useState(false);
  const [showGoogleHint, setShowGoogleHint] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!isOpen) return null;

  const resetMessages = () => {
    setErrorMsg(null);
    setProviderDisabled(false);
    setIsDuplicateEmail(false);
    setIsUserNotFound(false);
    setShowGoogleHint(false);
    setNotice(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setErrorMsg('Enter both your email address and password.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }
    if (mode === 'signup' && password.length < 6) {
      setErrorMsg('Password must be at least 6 characters long.');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'signup') {
        const trimmedName = displayName.trim().slice(0, 80);
        try {
          const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
          if (trimmedName) {
            await updateProfile(cred.user, { displayName: trimmedName }).catch(() => {});
          }
          onSignupComplete?.(trimmedName, cleanEmail);
          void sendEmailVerification(cred.user).catch(() => {});
          if (cred.user.emailVerified) {
            await syncUserProfileToFirestore(cred.user, trimmedName).catch(() => {});
          }
          if (mountedRef.current) {
            setNotice('Account created! Check your email for a verification link.');
            setPassword('');
          }
        } catch (firebaseErr) {
          if (!isProviderDisabledError(firebaseErr)) {
            throw firebaseErr;
          }
          const appUser = await serverSignup(cleanEmail, password, trimmedName);
          onServerAuthSuccess?.(appUser);
          if (mountedRef.current) {
            setPassword('');
            if (!fullScreen) onClose();
          }
        }
      } else {
        try {
          const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
          if (cred.user.emailVerified) {
            await syncUserProfileToFirestore(cred.user).catch(() => {});
          }
          if (mountedRef.current) {
            setPassword('');
            if (!fullScreen) onClose();
          }
        } catch (firebaseErr) {
          if (!isProviderDisabledError(firebaseErr)) {
            throw firebaseErr;
          }
          const appUser = await serverLogin(cleanEmail, password);
          onServerAuthSuccess?.(appUser);
          if (mountedRef.current) {
            setPassword('');
            if (!fullScreen) onClose();
          }
        }
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const formatted = formatAuthError(err);
      setErrorMsg(formatted.message);
      setProviderDisabled(Boolean(formatted.isProviderDisabled));
      setIsDuplicateEmail(Boolean(formatted.isDuplicateEmail));
      setIsUserNotFound(Boolean(formatted.isUserNotFound));
      setShowGoogleHint(Boolean(formatted.showGoogleHint));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    resetMessages();
    setBusy(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (cred.user.emailVerified) {
        await syncUserProfileToFirestore(cred.user).catch(() => {});
      }
      if (mountedRef.current && !fullScreen) onClose();
    } catch (err) {
      if (!mountedRef.current) return;
      const formatted = formatAuthError(err);
      setErrorMsg(formatted.message);
      setIsDuplicateEmail(Boolean(formatted.isDuplicateEmail));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    resetMessages();
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMsg('Enter your email above first, then click Forgot password.');
      return;
    }
    setBusy(true);
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      setNotice(`Password reset link sent to ${cleanEmail}.`);
    } catch (err) {
      if (isProviderDisabledError(err)) {
        setErrorMsg(
          'Password reset emails are unavailable right now. Please sign in with your password, create a new account with a different email, or use Continue with Google.'
        );
        setShowGoogleHint(true);
      } else {
        const formatted = formatAuthError(err);
        setErrorMsg(formatted.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (!user || user.provider !== 'firebase' || !user.firebaseUser) return;
    resetMessages();
    setBusy(true);
    try {
      await sendEmailVerification(user.firebaseUser);
      setNotice(`Verification email sent to ${user.email}.`);
    } catch (err) {
      const formatted = formatAuthError(err);
      setErrorMsg(formatted.message);
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    resetMessages();
    setBusy(true);
    try {
      if (user?.provider === 'password') {
        await serverLogout();
        onServerSignOut?.();
      } else {
        await signOut(auth);
      }
      onClose();
    } catch (err) {
      const formatted = formatAuthError(err);
      setErrorMsg(formatted.message);
    } finally {
      setBusy(false);
    }
  };

  const initial = (user?.displayName || user?.email || 'U').charAt(0).toUpperCase();

  const cardBody = (
    <div
      className="w-full max-w-[420px] bg-[#1E222D] border border-[#2A2E39] rounded-xl shadow-2xl overflow-hidden"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className="px-6 py-4 border-b border-[#2A2E39] flex items-center justify-between">
        <div>
          <h2 className="text-[16px] font-semibold text-[#F0F3FA]">
            {user ? 'Your Account' : mode === 'signup' ? 'Create account' : 'Log in'}
          </h2>
          <p className="text-[12px] text-[#868993] mt-0.5">
            {user
              ? 'Signed in to Maqsud Trading'
              : 'Access your screener, analyzer, and AI voice assistant'}
          </p>
        </div>
        {!fullScreen && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account modal"
            className="p-1.5 rounded-md text-[#868993] hover:text-[#F0F3FA] hover:bg-[#2A2E39] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="p-6">
        {user ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3.5 pb-4 border-b border-[#2A2E39]">
              <div className="w-11 h-11 rounded-full bg-[#2962FF] text-white font-semibold text-base flex items-center justify-center shrink-0">
                {initial}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-[#F0F3FA] truncate">
                  {user.displayName || 'Trader'}
                </div>
                <div className="text-xs text-[#B2B5BE] truncate font-mono">
                  {user.email}
                </div>
              </div>
            </div>

            {user.provider === 'firebase' && (
              <div className="flex items-center justify-between text-xs py-1">
                <span className="text-[#868993]">Email verification</span>
                {user.emailVerified ? (
                  <span className="inline-flex items-center gap-1.5 text-[#089981] font-medium">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Verified
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleResendVerification}
                    className="inline-flex items-center gap-1 text-[#2962FF] hover:text-[#5B8EFF] font-medium cursor-pointer disabled:opacity-50"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    Verify email
                  </button>
                )}
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-[#F23645]/10 border border-[#F23645]/30 text-xs text-[#F87171] flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#F23645]" />
                <span>{errorMsg}</span>
              </div>
            )}

            {notice && (
              <div className="p-3 rounded-lg bg-[#089981]/10 border border-[#089981]/30 text-xs text-[#4ADE80] flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#089981]" />
                <span>{notice}</span>
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={handleSignOut}
              className="w-full py-2.5 px-4 rounded-lg border border-[#363A45] bg-[#131722] hover:bg-[#2A2E39] text-sm font-medium text-[#F0F3FA] inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              <LogOut className="w-4 h-4" />
              Sign out
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Segmented Log In / Sign Up Switch */}
            <div className="grid grid-cols-2 p-1 rounded-lg bg-[#131722] border border-[#2A2E39]">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  resetMessages();
                }}
                className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  mode === 'login'
                    ? 'bg-[#2A2E39] text-[#F0F3FA]'
                    : 'text-[#868993] hover:text-[#D1D4DC]'
                }`}
              >
                Log in
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  resetMessages();
                }}
                className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  mode === 'signup'
                    ? 'bg-[#2A2E39] text-[#F0F3FA]'
                    : 'text-[#868993] hover:text-[#D1D4DC]'
                }`}
              >
                Sign up
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
              {mode === 'signup' && (
                <div>
                  <label
                    htmlFor="auth-name"
                    className="block text-xs font-medium text-[#B2B5BE] mb-1.5"
                  >
                    Name
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    autoComplete="name"
                    maxLength={80}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Your name (optional)"
                    className="w-full px-3 py-2.5 rounded-lg bg-[#131722] border border-[#2A2E39] focus:border-[#2962FF] text-sm text-[#F0F3FA] placeholder-[#5D606B] outline-none transition-colors"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-xs font-medium text-[#B2B5BE] mb-1.5"
                >
                  Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full px-3 py-2.5 rounded-lg bg-[#131722] border border-[#2A2E39] focus:border-[#2962FF] text-sm text-[#F0F3FA] placeholder-[#5D606B] outline-none transition-colors"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="auth-password"
                    className="block text-xs font-medium text-[#B2B5BE]"
                  >
                    Password
                  </label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={handleResetPassword}
                      disabled={busy}
                      className="text-[11px] text-[#2962FF] hover:text-[#5B8EFF] cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={mode === 'signup' ? 6 : 1}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'signup' ? 'At least 6 characters' : 'Enter password'}
                    className="w-full pl-3 pr-10 py-2.5 rounded-lg bg-[#131722] border border-[#2A2E39] focus:border-[#2962FF] text-sm text-[#F0F3FA] placeholder-[#5D606B] outline-none transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#868993] hover:text-[#F0F3FA] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-[#F23645]/10 border border-[#F23645]/35 text-xs text-[#FCA5A5] space-y-2.5"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#F23645]" />
                    <span>{errorMsg}</span>
                  </div>
                  {(isDuplicateEmail || isUserNotFound || providerDisabled || showGoogleHint) && (
                    <div className="pl-6 flex flex-wrap items-center gap-x-3 gap-y-2">
                      {isDuplicateEmail && (
                        <button
                          type="button"
                          onClick={() => {
                            setMode('login');
                            resetMessages();
                          }}
                          className="text-[11.5px] font-semibold text-[#5B8EFF] hover:text-[#8AB4FF] underline underline-offset-2 cursor-pointer"
                        >
                          Switch to Log in
                        </button>
                      )}
                      {isUserNotFound && (
                        <button
                          type="button"
                          onClick={() => {
                            setMode('signup');
                            resetMessages();
                          }}
                          className="text-[11.5px] font-semibold text-[#5B8EFF] hover:text-[#8AB4FF] underline underline-offset-2 cursor-pointer"
                        >
                          Switch to Sign up
                        </button>
                      )}
                      {providerDisabled && (
                        <a
                          href={FIREBASE_AUTH_PROVIDERS_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#5B8EFF] hover:text-[#8AB4FF] underline underline-offset-2"
                        >
                          Open Firebase Sign-in settings
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {(providerDisabled || showGoogleHint) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleGoogleSignIn}
                          className="text-[11.5px] font-semibold text-[#4ADE80] hover:text-[#86EFAC] underline underline-offset-2 cursor-pointer disabled:opacity-50"
                        >
                          Use Google instead
                        </button>
                      )}
                    </div>
                  )}
                  {providerDisabled && (
                    <ol className="text-[11px] text-[#D1D4DC] pl-10 list-decimal space-y-0.5 leading-relaxed">
                      <li>Open Firebase Console (link above) for project <span className="font-mono text-[#F0F3FA]">{firebaseConfig.projectId}</span></li>
                      <li>Click <span className="font-medium text-[#F0F3FA]">Email/Password</span> under Sign-in providers</li>
                      <li>Toggle <span className="font-medium text-[#F0F3FA]">Enable</span> on and click <span className="font-medium text-[#F0F3FA]">Save</span></li>
                    </ol>
                  )}
                </div>
              )}

              {notice && (
                <div className="p-3 rounded-lg bg-[#089981]/10 border border-[#089981]/30 text-xs text-[#4ADE80] flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#089981]" />
                  <span>{notice}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 px-4 rounded-lg bg-[#2962FF] hover:bg-[#1E53E5] text-sm font-semibold text-white transition-colors cursor-pointer disabled:opacity-50"
              >
                {busy
                  ? 'Please wait...'
                  : mode === 'signup'
                  ? 'Create account'
                  : 'Log in'}
              </button>
            </form>

            <div className="flex items-center gap-3">
              <div className="h-px flex-1 bg-[#2A2E39]" />
              <span className="text-[11px] text-[#868993]">or</span>
              <div className="h-px flex-1 bg-[#2A2E39]" />
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={handleGoogleSignIn}
              className="w-full py-2.5 px-4 rounded-lg bg-[#131722] hover:bg-[#2A2E39] border border-[#363A45] text-sm font-medium text-[#F0F3FA] inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#EA4335"
                  d="M12 10.2v3.9h5.4c-.2 1.2-.9 2.3-2 3l3.2 2.5c1.9-1.7 3-4.3 3-7.4 0-.7-.1-1.4-.2-2H12z"
                />
                <path
                  fill="#34A853"
                  d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6C4.7 19.8 8.1 22 12 22z"
                />
                <path
                  fill="#FBBC05"
                  d="M6.4 14c-.2-.6-.3-1.3-.3-2s.1-1.4.3-2V7.4H3.1C2.4 8.8 2 10.4 2 12s.4 3.2 1.1 4.6L6.4 14z"
                />
                <path
                  fill="#4285F4"
                  d="M12 5.9c1.5 0 2.8.5 3.8 1.5l2.9-2.9C17 2.9 14.7 2 12 2 8.1 2 4.7 4.2 3.1 7.4L6.4 10c.8-2.3 3-4.1 5.6-4.1z"
                />
              </svg>
              Continue with Google
            </button>
          </div>
        )}
      </div>
    </div>
  );

  if (fullScreen) {
    return (
      <div className="min-h-screen w-full bg-[#131722] text-[#D1D4DC] flex flex-col items-center justify-center p-4 sm:p-6 relative overflow-hidden">
        {/* Subtle TradingView chart grid backdrop */}
        <div
          className="absolute inset-0 pointer-events-none opacity-[0.07]"
          style={{
            backgroundImage:
              'linear-gradient(to right, #4A4F5E 1px, transparent 1px), linear-gradient(to bottom, #4A4F5E 1px, transparent 1px)',
            backgroundSize: '48px 48px',
          }}
        />
        <div className="relative z-10 flex flex-col items-center w-full">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-9 h-9 rounded-lg bg-[#2962FF] flex items-center justify-center shrink-0">
              <CandlestickChart className="w-5 h-5 text-white stroke-[2.2]" />
            </div>
            <span className="text-xl font-bold tracking-tight text-[#F0F3FA]">
              Maqsud Trading
            </span>
          </div>
          {cardBody}
          <p className="mt-6 text-[12px] text-[#5D606B] text-center">
            Whole-market screener · Technical analyzer · AI voice chat
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={user ? 'Account settings' : mode === 'signup' ? 'Create account' : 'Log in'}
    >
      {cardBody}
    </div>
  );
};
