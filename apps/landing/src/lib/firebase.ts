import { FirebaseError, initializeApp } from "firebase/app";
import {
  browserPopupRedirectResolver,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  initializeAuth,
  inMemoryPersistence,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  type User,
} from "firebase/auth";

const MESSAGES: Record<string, string> = {
  "auth/popup-closed-by-user": "The sign-in window was closed. Please try again.",
  "auth/cancelled-popup-request": "The sign-in window was closed. Please try again.",
  "auth/user-cancelled": "Sign-in was cancelled. Please try again.",
  "auth/popup-blocked": "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.",
  "auth/account-exists-with-different-credential":
    "You’ve already signed in with this email another way. Use that method, or get a sign-in code by email.",
  "auth/invalid-credential": "Incorrect email or password.",
  "auth/wrong-password": "Incorrect email or password.",
  "auth/user-not-found": "Incorrect email or password.",
  "auth/invalid-email": "Enter a valid email address.",
  "auth/email-already-in-use": "An account with this email already exists. Sign in or reset your password.",
  "auth/weak-password": "Choose a stronger password with at least 6 characters.",
  "auth/password-does-not-meet-requirements": "Choose a stronger password. Mix upper and lower case letters, numbers and symbols.",
  "auth/user-disabled": "This account has been disabled.",
  "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
  "auth/network-request-failed": "Couldn’t reach the server. Check your connection and try again.",
};

async function explain<T>(action: Promise<T>): Promise<T> {
  try {
    return await action;
  } catch (error) {
    if (!(error instanceof FirebaseError)) throw error;
    // Lỗi lạ thường do cấu hình sai trong Firebase Console, nên cần thấy được mã lỗi.
    if (!MESSAGES[error.code]) console.error(error);
    throw new Error(MESSAGES[error.code] ?? "We couldn’t sign you in. Please try another method.");
  }
}

export type FirebaseSession = User;

/** Đăng nhập Firebase trong trình duyệt. Phiên lâu dài là cookie của API nên không lưu gì của Firebase. */
export function createFirebase(config: { projectId: string; apiKey: string; authDomain: string }) {
  const auth = initializeAuth(initializeApp(config), {
    persistence: inMemoryPersistence,
    popupRedirectResolver: browserPopupRedirectResolver,
  });
  // Trang đặt lại mật khẩu và thư xác minh theo ngôn ngữ của trình duyệt.
  auth.useDeviceLanguage();

  return {
    async withGoogle(): Promise<User> {
      // Luôn cho chọn tài khoản, vì máy dùng chung có thể đang đăng nhập sẵn tài khoản khác.
      const provider = new GoogleAuthProvider().setCustomParameters({ prompt: "select_account" });
      return (await explain(signInWithPopup(auth, provider))).user;
    },
    async withPassword(email: string, password: string): Promise<User> {
      return (await explain(signInWithEmailAndPassword(auth, email, password))).user;
    },
    async register(email: string, password: string): Promise<User> {
      return (await explain(createUserWithEmailAndPassword(auth, email, password))).user;
    },
    /** Không cho biết email có tài khoản hay không. */
    async resetPassword(email: string): Promise<void> {
      const sent = sendPasswordResetEmail(auth, email).catch((error: unknown) => {
        if (!(error instanceof FirebaseError && error.code === "auth/user-not-found")) throw error;
      });
      await explain(sent);
    },
    sendVerification: (user: User) => explain(sendEmailVerification(user)),
    /** Đọc lại trạng thái xác minh sau khi người dùng mở link trong thư. */
    async isVerified(user: User): Promise<boolean> {
      await explain(user.reload());
      return user.emailVerified;
    },
    /** Luôn lấy token mới, vì token cũ còn ghi email chưa xác minh. */
    idToken: (user: User) => explain(user.getIdToken(true)),
  };
}

