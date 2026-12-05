import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CameraFooter, CameraFrame, CameraHeader } from "../components/CameraChrome";
import { Shell } from "../components/Shell";
import { Skeleton } from "../components/ui";
import { useAuth } from "../lib/auth";
import { clearDemoSessionFlag } from "../lib/demoSession";
import { authApi } from "../lib/endpoints";
import { useT } from "../lib/i18n";
import {
  peekCameraStartDestination,
  takeCameraStartDestination,
  takeInviteDestination,
} from "../lib/post_signup_destination";
import { useDocumentMeta } from "../lib/seo";

type State = "loading" | "success" | "invalid";

export default function VerifyEmailPage() {
  const { token = "" } = useParams<{ token: string }>();
  const { t, locale } = useT();
  const { user, refresh, setSession } = useAuth();
  const navigate = useNavigate();
  useDocumentMeta("verify.page_title", "verify.banner_body");
  const [state, setState] = useState<State>("loading");
  // A camera-only sign-up (chosen on /camera/start) verifies in the camera's
  // own frame and goes straight back to the camera start page, never through
  // the Weddly onboarding screen.
  const [cameraPending] = useState(() => peekCameraStartDestination() !== null);

  useEffect(() => {
    if (!token) {
      setState("invalid");
      return;
    }
    let cancelled = false;
    authApi
      .verifyEmail(token)
      .then(async (res) => {
        if (cancelled) return;
        if ("token" in res) {
          // A pending signup: this click just created the account, and the
          // response is its first session. Sign them in and hand off to
          // onboarding — for the password-register path this IS the moment the
          // user becomes real, so there's nothing to go "back" to.
          clearDemoSessionFlag();
          setSession(res.token, res.user);
          setState("success");
          const camera = takeCameraStartDestination();
          // A partner who signed up from an invite link goes straight to that
          // link, so they accept it rather than creating a workspace here.
          const invite = takeInviteDestination();
          navigate(res.user.role === "vendor" ? "/vendor" : (camera ?? invite ?? "/onboarding"), {
            replace: true,
          });
          return;
        }
        // An account that already existed and just got verified (vendor
        // register, a resend, any pre-pending_signups user). No session comes
        // back — they sign in normally.
        setState("success");
        // If they're logged in here, refresh so the banner disappears.
        if (user) await refresh();
      })
      .catch(() => {
        if (!cancelled) setState("invalid");
      });
    return () => {
      cancelled = true;
    };
    // refresh is stable from the auth provider; we only react to token + user presence
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (cameraPending) {
    return (
      <CameraFrame lang={locale}>
        <CameraHeader />
        <main className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center justify-center px-4 pb-16 pt-6 text-center sm:px-6 sm:pt-12">
          <p className="text-base text-paper-300" role="status">
            {state === "loading" && t("common.loading")}
            {state === "success" && t("verify.page_success")}
            {state === "invalid" && t("verify.page_invalid")}
          </p>
        </main>
        <CameraFooter />
      </CameraFrame>
    );
  }

  return (
    <Shell>
      <div className="mx-auto max-w-md">
        <div className="card">
          {state === "loading" ? (
            <>
              <Skeleton variant="circle" width={40} />
              <Skeleton variant="block" height={28} rounded="md" className="mt-4 w-3/5" />
              <div className="mt-4 flex flex-col gap-2">
                <Skeleton variant="line" height={12} width="85%" />
                <Skeleton variant="line" height={12} width="55%" />
              </div>
            </>
          ) : (
            <>
              <h1 className="text-2xl">{t("verify.page_title")}</h1>
              <p className="mt-4 text-sm text-ink-700">
                {state === "success" && t("verify.page_success")}
                {state === "invalid" && t("verify.page_invalid")}
              </p>
              <p className="mt-4 text-sm text-ink-600">
                <Link to={user ? "/app" : "/login"} className="font-medium text-ink-900 underline">
                  {user ? t("verify.page_back_to_app") : t("auth.back_to_login")}
                </Link>
              </p>
            </>
          )}
        </div>
      </div>
    </Shell>
  );
}
