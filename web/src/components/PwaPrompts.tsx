import { useEffect, useState, type ReactNode } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { Button } from '@/components/ui/button';

/**
 * PWA install and update prompts.
 *
 * The service worker is registered with `registerType: 'prompt'`, not
 * `autoUpdate`: swapping the running application out from under a nurse in the
 * middle of a vitals form is worse than showing a reload prompt. This component
 * is the only place that asks, and it is mounted outside the authenticated shell
 * so it also appears on the login screen.
 */

const INSTALL_DISMISSED_KEY = 'springcare.pwa.install-dismissed';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function isStandalone(): boolean {
  const byMedia = window.matchMedia?.('(display-mode: standalone)').matches ?? false;
  const byNavigator =
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return byMedia || byNavigator;
}

function installWasDismissed(): boolean {
  try {
    return window.localStorage.getItem(INSTALL_DISMISSED_KEY) === '1';
  } catch {
    // Private browsing can make storage throw. Treat it as "not dismissed".
    return false;
  }
}

export function PwaPrompts() {
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installDismissed, setInstallDismissed] = useState(installWasDismissed);
  const [standalone] = useState(isStandalone);

  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW();

  useEffect(() => {
    const onPrompt = (event: Event) => {
      // Chrome shows its own mini-infobar unless the default is prevented. We
      // want the install action in the app's chrome, where staff can find it.
      event.preventDefault();
      setInstallEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallEvent(null);

    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const dismissInstall = () => {
    setInstallDismissed(true);
    try {
      window.localStorage.setItem(INSTALL_DISMISSED_KEY, '1');
    } catch {
      // Not fatal: the prompt stays hidden for this session only.
    }
  };

  const install = async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    const choice = await installEvent.userChoice;
    setInstallEvent(null);
    if (choice.outcome === 'dismissed') dismissInstall();
  };

  const showInstall = installEvent !== null && !installDismissed && !standalone;

  if (!showInstall && !needRefresh && !offlineReady) return null;

  return (
    <div
      data-print="hide"
      className="fixed bottom-4 right-4 z-50 w-[min(22rem,calc(100vw-2rem))] space-y-2"
      aria-live="polite"
    >
      {needRefresh ? (
        <PromptCard
          icon={<RefreshCw aria-hidden="true" className="size-4 shrink-0" />}
          title="A new version is ready"
          onDismiss={() => setNeedRefresh(false)}
        >
          <p className="mt-1 text-xs text-text-muted">
            Reload when you are not in the middle of a form. Your saved work stays on this device.
          </p>
          <div className="mt-3 flex gap-2">
            <Button size="sm" onClick={() => void updateServiceWorker(true)}>
              Reload now
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setNeedRefresh(false)}>
              Later
            </Button>
          </div>
        </PromptCard>
      ) : null}

      {showInstall ? (
        <PromptCard
          icon={<Download aria-hidden="true" className="size-4 shrink-0" />}
          title="Install on this workstation"
          onDismiss={dismissInstall}
        >
          <p className="mt-1 text-xs text-text-muted">
            Add Spring Care to the desktop so it opens without a browser tab. Offline files and
            local records keep working.
          </p>
          <div className="mt-3 flex gap-2">
            <Button size="sm" onClick={() => void install()}>
              Install app
            </Button>
            <Button size="sm" variant="ghost" onClick={dismissInstall}>
              Not now
            </Button>
          </div>
        </PromptCard>
      ) : null}

      {offlineReady ? (
        <PromptCard
          icon={<Download aria-hidden="true" className="size-4 shrink-0" />}
          title="Ready to work offline"
          onDismiss={() => setOfflineReady(false)}
        >
          <p className="mt-1 text-xs text-text-muted">
            The application shell is cached. This device can open without the internet.
          </p>
        </PromptCard>
      ) : null}
    </div>
  );
}

function PromptCard({
  icon,
  title,
  onDismiss,
  children,
}: {
  icon: ReactNode;
  title: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border/80 bg-surface p-3.5 shadow-modal">
      <div className="flex items-start gap-2">
        <span className="grid size-7 shrink-0 place-items-center rounded-sm bg-spring-50 text-spring-800">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-text">{title}</p>
          {children}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={`Dismiss ${title}`}
          className="rounded-xs p-0.5 text-text-muted hover:bg-surface-sunken hover:text-text"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </div>
    </section>
  );
}
