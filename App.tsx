import { onCachedValue, getSalesRecentCutoffMs, flushOfflineOutbox } from "./firebaseCache";

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { db } from './firebase';
import { ref, onValue, set, update, onDisconnect, serverTimestamp, remove, query, orderByChild, startAt, runTransaction } from "firebase/database";
import { User, AppSettings, AppNotification } from './types';
import Login from './components/Login';
import Sidebar from './components/Sidebar';
import DailySales from './components/DailySales';
import SalesLog from './components/SalesLog';
import InventoryRegistration from './components/InventoryRegistration';
import InventoryLog from './components/InventoryLog';
import CompetitorPrices from './components/CompetitorPrices';
import CompetitorReports from './components/CompetitorReports';
import ProductsRegistry from './components/ProductsRegistry';
import { CustomerFeedbackComponent } from './components/CustomerFeedback';
import LeaveBalanceComponent from './components/LeaveBalance';
import LeaveRequests from './components/LeaveRequests';
import LeaveAssistantChat from './components/LeaveAssistantChat';
import Attendance from './components/Attendance';
import BranchNumbers from './components/BranchNumbers';
import Employees from './components/Employees';
import Updates from './components/Updates';
import Settings from './components/Settings';
import { CURRENT_APP_VERSION, SEEN_APP_VERSION_STORAGE_KEY } from './data/appUpdates';
import { isMenaAhmed, normalizeArabicText } from './utils/textUtils';
import { Home, LogOut, Phone, Wifi, WifiOff, Menu, X, Palette, Bell, MailOpen, Check, Trash2, Clock, Copy, ExternalLink, Sparkles, MessageCircle, ChevronUp, Download, Smartphone, Monitor, Share2, PlusSquare, CheckCircle2, ShoppingCart, FileText, TrendingUp, BarChart2, CalendarOff, CalendarPlus, MessageSquareQuote, UserCheck, Scale, RefreshCw } from 'lucide-react';
import { INITIAL_MARKETS } from './constants';
import { GlobalDialogHost, appAlert } from './utils/dialog';
import { useModalBodyLock } from './utils/modalLock';
import {
  getOrCreatePersistentDeviceId,
  getDeviceReadableInfo,
  registerTrustedAdminDevice,
  isCurrentDeviceTrustedAdmin,
  isTrustedAdminLocalSync,
  computeHardwareSignature
} from './utils/deviceBinding';
import { startActivitySession, endActivitySession } from './utils/activityLogger';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const DEFAULT_SETTINGS: AppSettings = {
  appName: "Soft Rose Modern Trade",
  tickerText: "أهلاً بكم في نظام سوفت روز للتجارة الحديثة",
  tickerEnabled: true,
  whatsappNumber: "",
  appDownloadLink: "",
  appStoreLink: "",
  permissions: {
    showSalesLog: true, 
    showInventoryLog: false, 
    showInventoryReg: false, 
    showCompetitorReports: false,
    showDailySales: true,
    showCompetitorPrices: true
  }
};

class SectionErrorBoundary extends React.Component<
  { sectionName: string; children: React.ReactNode },
  { hasError: boolean }
> {
  declare props: { sectionName: string; children: React.ReactNode };
  declare state: { hasError: boolean };
  declare setState: (nextState: { hasError: boolean }) => void;

  constructor(props: { sectionName: string; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(error: unknown) {
    console.error(`Error in section ${this.props.sectionName}:`, error);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center min-h-[45vh] gap-4 text-center p-6">
          <p className="text-red-300 font-bold text-sm sm:text-base">
            تعذر تحميل قسم ({this.props.sectionName})، يرجى المحاولة مرة أخرى.
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false })}
            className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs sm:text-sm shadow transition cursor-pointer"
          >
            إعادة المحاولة
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(null);
  const [currentView, setCurrentView] = useState<string>('sales');
  const [mountedViews, setMountedViews] = useState<string[]>(['sales']);
  const [activeTabHighlight, setActiveTabHighlight] = useState<string>('sales');
  const [theme, setTheme] = useState<'dark'>('dark');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [markets, setMarkets] = useState<string[]>([]);
  const [products, setProducts] = useState<{id: string, name: string, category: string, order?: number}[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [welcomeToast, setWelcomeToast] = useState<string | null>(null);
  
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotifDropdown, setShowNotifDropdown] = useState(false);
  const [selectedNotif, setSelectedNotif] = useState<AppNotification | null>(null);
  const [highlightSaleId, setHighlightSaleId] = useState<string | null>(null);
  const [openAddLeaveTrigger, setOpenAddLeaveTrigger] = useState<number>(0);
  const [openComparisonTrigger, setOpenComparisonTrigger] = useState<number>(0);
  const [userHasSalesOrTarget, setUserHasSalesOrTarget] = useState<boolean>(false);
  const [pendingDeviceRequestsCount, setPendingDeviceRequestsCount] = useState<number>(0);
  const [pendingLeaveRequestsCount, setPendingLeaveRequestsCount] = useState<number>(0);
  const [isLeaveRequestsModalOpen, setIsLeaveRequestsModalOpen] = useState<boolean>(false);

  useEffect(() => {
    const handler = (e: Event) => {
      const open = Boolean((e as CustomEvent<{ open?: boolean }>)?.detail?.open);
      setIsLeaveRequestsModalOpen(open);
      if (open) setIsSidebarOpen(false);
    };
    window.addEventListener('softrose:leave-requests-modal', handler);
    return () => window.removeEventListener('softrose:leave-requests-modal', handler);
  }, []);

  const mainRef = useRef<HTMLElement>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);

  // حالات تثبيت التطبيق (PWA) والتحديث الآمن والنافذة المنبثقة للتثبيت
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => (typeof window !== 'undefined' && (window as any).__deferredPrompt) || null
  );
  const [isPWAInstalled, setIsPWAInstalled] = useState(false);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [swUpdateBanner, setSwUpdateBanner] = useState<'available' | 'reloading' | null>(null);
  const hasReloadedForUpdateRef = useRef(false);
  const waitingForControllerReloadRef = useRef(false);
  const waitingSwWorkerRef = useRef<ServiceWorker | null>(null);

  useModalBodyLock(showInstallModal || Boolean(selectedNotif) || Boolean(user && swUpdateBanner));

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsPWAInstalled(isStandalone);

    if ((window as any).__deferredPrompt) {
      setDeferredPrompt((window as any).__deferredPrompt);
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      (window as any).__deferredPrompt = e;
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      console.log('تم التقاط حدث التثبيت بنجاح وجاهز للاستخدام');
    };

    const handleAppInstalled = () => {
      setIsPWAInstalled(true);
      (window as any).__deferredPrompt = null;
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const handleInstallAppButtonClick = async () => {
    const activePrompt: BeforeInstallPromptEvent | null =
      deferredPrompt || (typeof window !== 'undefined' ? (window as any).__deferredPrompt : null);

    if (activePrompt) {
      try {
        // إظهار نافذة التثبيت الرسمية للمتصفح مباشرة
        await activePrompt.prompt();
        const { outcome } = await activePrompt.userChoice;
        if (outcome === 'accepted') {
          console.log('المستخدم قام بتثبيت التطبيق بنجاح');
          setIsPWAInstalled(true);
        } else {
          console.log('المستخدم ألغى عملية التثبيت');
        }
      } catch (err) {
        console.error('PWA install error:', err);
      }
      // تصفير المتغير بعد الاستخدام
      (window as any).__deferredPrompt = null;
      setDeferredPrompt(null);
    } else {
      // إذا كان المتصفح لا يدعم التثبيت المباشر أو كان التطبيق مثبتاً بالفعل
      appAlert('التطبيق مثبت بالفعل، أو أن متصفحك يطلب منك التثبيت من القائمة الثلاثية بالأعلى.');
    }
  };

  const clearOldAppCachesAndReload = useCallback(async () => {
    if (hasReloadedForUpdateRef.current) return;
    hasReloadedForUpdateRef.current = true;
    try {
      localStorage.setItem(SEEN_APP_VERSION_STORAGE_KEY, CURRENT_APP_VERSION);
    } catch {
      // Non-fatal
    }
    const PRESERVED_CACHES = new Set([
      'soft-rose-device-vault',
      'imgbb-permanent-images',
      'google-fonts-cache',
      'gstatic-fonts-cache'
    ]);
    try {
      if (typeof caches !== 'undefined') {
        const cacheNames = await caches.keys();
        await Promise.all(
          cacheNames
            .filter((name) => !PRESERVED_CACHES.has(name))
            .map((name) => caches.delete(name).catch(() => false))
        );
      }
    } catch {
      // Non-fatal
    }
    window.location.reload();
  }, []);

  // فحص وجود إصدار جديد عند دخول أي حساب لعرض رسالة "يوجد تحديث" وزر "حدث الآن"
  useEffect(() => {
    if (!user) return;
    try {
      const seenVersion = localStorage.getItem(SEEN_APP_VERSION_STORAGE_KEY);
      if (seenVersion !== CURRENT_APP_VERSION) {
        setSwUpdateBanner((prev) => (prev === 'reloading' ? 'reloading' : 'available'));
      }
    } catch {
      // Non-fatal
    }

    if (typeof window !== 'undefined' && import.meta.env.PROD && navigator.onLine) {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistration()
          .then((reg) => {
            if (!reg) return;
            if (reg.waiting && navigator.serviceWorker.controller) {
              waitingSwWorkerRef.current = reg.waiting;
              setSwUpdateBanner((prev) => (prev === 'reloading' ? 'reloading' : 'available'));
            }
            reg.update().catch(() => {});
          })
          .catch(() => {});
      }

      // Check live deployed entry script hash so the update modal appears immediately on login when a new build is live
      const currentScript = Array.from(document.querySelectorAll('script[type="module"][src]'))
        .map((s) => s.getAttribute('src') || '')
        .find((src) => src.includes('/assets/') || src.includes('index'));
      if (currentScript) {
        fetch(`/?_v=${Date.now()}`, { cache: 'no-store' })
          .then((res) => (res.ok ? res.text() : ''))
          .then((html) => {
            if (!html || hasReloadedForUpdateRef.current) return;
            const match = html.match(/<script[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/i);
            const latestScript = match?.[1] || '';
            if (latestScript && latestScript !== currentScript) {
              setSwUpdateBanner((prev) => (prev === 'reloading' ? 'reloading' : 'available'));
            }
          })
          .catch(() => {});
      }
    }
  }, [user?.username]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    // In Vite development mode, unregister any stale production sw.js workers so dynamic module imports are never intercepted by outdated caches
    if (!import.meta.env.PROD) {
      navigator.serviceWorker.getRegistrations()
        .then((regs) => {
          regs.forEach((reg) => {
            const scriptUrl = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
            if (scriptUrl.endsWith('/sw.js')) {
              reg.unregister().catch(() => {});
            }
          });
        })
        .catch(() => {});
      return;
    }

    let isDisposed = false;
    let swReg: ServiceWorkerRegistration | null = null;
    let updateInterval: ReturnType<typeof setInterval> | null = null;
    let trackedInstallingWorker: ServiceWorker | null = null;
    let lastUpdateCheckAt = 0;

    const hadControllerAtMount = Boolean(navigator.serviceWorker.controller);
    let sawUpdateFound = false;

    const markUpdateAvailable = (waitingWorker?: ServiceWorker | null) => {
      if (isDisposed || hasReloadedForUpdateRef.current) return;
      if (waitingWorker) {
        waitingSwWorkerRef.current = waitingWorker;
      }
      setSwUpdateBanner((prev) => (prev === 'reloading' ? 'reloading' : 'available'));
    };

    const handleControllerChange = () => {
      if (isDisposed || hasReloadedForUpdateRef.current) return;
      if (waitingForControllerReloadRef.current) {
        void clearOldAppCachesAndReload();
        return;
      }
      if (!hadControllerAtMount && !sawUpdateFound) return;
      markUpdateAvailable(null);
    };

    const handleInstallingStateChange = () => {
      if (
        trackedInstallingWorker &&
        trackedInstallingWorker.state === 'installed' &&
        navigator.serviceWorker.controller
      ) {
        markUpdateAvailable(trackedInstallingWorker);
      }
    };

    const attachInstallingWatcher = (worker: ServiceWorker | null) => {
      if (!worker) return;
      sawUpdateFound = true;
      if (trackedInstallingWorker === worker) return;
      if (trackedInstallingWorker) {
        trackedInstallingWorker.removeEventListener('statechange', handleInstallingStateChange);
      }
      trackedInstallingWorker = worker;
      trackedInstallingWorker.addEventListener('statechange', handleInstallingStateChange);
      if (worker.state === 'installed' && navigator.serviceWorker.controller) {
        markUpdateAvailable(worker);
      }
    };

    const handleUpdateFound = () => {
      if (!swReg || !swReg.installing) return;
      attachInstallingWatcher(swReg.installing);
    };

    const checkEntryScriptHashFallback = async () => {
      // Lightweight fallback ONLY when no active Service Worker controller handles updates
      if (navigator.serviceWorker.controller || !navigator.onLine || hasReloadedForUpdateRef.current) return;
      try {
        const currentScript = Array.from(document.querySelectorAll('script[type="module"][src]'))
          .map((s) => s.getAttribute('src') || '')
          .find((src) => src.includes('/assets/') || src.includes('index'));
        if (!currentScript) return;
        const res = await fetch(`/?_v=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const html = await res.text();
        const match = html.match(/<script[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/i);
        const latestScript = match?.[1] || '';
        if (latestScript && latestScript !== currentScript) {
          markUpdateAvailable(null);
        }
      } catch {
        // Non-fatal
      }
    };

    const triggerUpdateCheck = (force = false) => {
      if (!swReg || !navigator.onLine) return;
      const now = Date.now();
      if (!force && now - lastUpdateCheckAt < 4000) return;
      lastUpdateCheckAt = now;

      if (swReg.waiting && navigator.serviceWorker.controller) {
        sawUpdateFound = true;
        markUpdateAvailable(swReg.waiting);
        return;
      }
      if (swReg.installing) {
        attachInstallingWatcher(swReg.installing);
      }

      swReg.update()
        .then(() => {
          if (isDisposed || !swReg) return;
          if (swReg.waiting && navigator.serviceWorker.controller) {
            sawUpdateFound = true;
            markUpdateAvailable(swReg.waiting);
          } else if (swReg.installing) {
            attachInstallingWatcher(swReg.installing);
          } else if (!navigator.serviceWorker.controller) {
            void checkEntryScriptHashFallback();
          }
        })
        .catch(() => {});
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerUpdateCheck(false);
      }
    };

    const handleWindowFocus = () => {
      triggerUpdateCheck(false);
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      triggerUpdateCheck(Boolean(e?.persisted));
    };

    const handleOnlineCheck = () => {
      triggerUpdateCheck(true);
    };

    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handleOnlineCheck);

    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (isDisposed) return;
        swReg = reg;
        if (reg.waiting && navigator.serviceWorker.controller) {
          sawUpdateFound = true;
          markUpdateAvailable(reg.waiting);
        }
        if (reg.installing) {
          attachInstallingWatcher(reg.installing);
        }
        reg.addEventListener('updatefound', handleUpdateFound);
        triggerUpdateCheck(true);
        updateInterval = setInterval(() => {
          if (document.visibilityState === 'visible') {
            triggerUpdateCheck(false);
          }
        }, 15000);
      })
      .catch(() => {});

    return () => {
      isDisposed = true;
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handleOnlineCheck);
      if (swReg) {
        swReg.removeEventListener('updatefound', handleUpdateFound);
      }
      if (trackedInstallingWorker) {
        trackedInstallingWorker.removeEventListener('statechange', handleInstallingStateChange);
      }
      if (updateInterval) {
        clearInterval(updateInterval);
      }
    };
  }, [clearOldAppCachesAndReload]);

  const handleApplyImmediateReload = useCallback(async () => {
    setSwUpdateBanner('reloading');
    try {
      localStorage.setItem(SEEN_APP_VERSION_STORAGE_KEY, CURRENT_APP_VERSION);
    } catch {
      // Non-fatal
    }
    try {
      if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        const waitingWorker = reg?.waiting || waitingSwWorkerRef.current;
        if (waitingWorker) {
          waitingForControllerReloadRef.current = true;
          waitingWorker.postMessage({ type: 'SKIP_WAITING' });
          setTimeout(() => {
            void clearOldAppCachesAndReload();
          }, 500);
          return;
        }
      }
    } catch {
      // Fallback to immediate cache clear + reload
    }
    void clearOldAppCachesAndReload();
  }, [clearOldAppCachesAndReload]);

  const getConfiguredDownloadUrl = (): string => {
    const raw = (settings.appStoreLink && settings.appStoreLink.trim()) ||
                (settings.appDownloadLink && settings.appDownloadLink.trim()) ||
                '';
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw) || raw.startsWith('/')) return raw;
    return `https://${raw}`;
  };

  const handleDownloadAppClick = async () => {
    const configuredUrl = getConfiguredDownloadUrl();
    if (configuredUrl) {
      const link = document.createElement('a');
      link.href = configuredUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }
    if (deferredPrompt || (typeof window !== 'undefined' && (window as any).__deferredPrompt)) {
      await handleInstallAppButtonClick();
      return;
    }
    appAlert('يرجى إدخال رابط التطبيق في (الإعدادات > إعدادات التطبيق) أو اتباع تعليمات التثبيت بالأسفل.');
  };

  useEffect(() => {
    const mainEl = mainRef.current;
    let rafId: number | null = null;
    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const scrollPos = mainEl ? mainEl.scrollTop : (window.scrollY || document.documentElement.scrollTop);
        const shouldShow = scrollPos > 120;
        setShowScrollTop(prev => (prev === shouldShow ? prev : shouldShow));
      });
    };

    if (mainEl) {
      mainEl.addEventListener('scroll', handleScroll, { passive: true });
    }
    window.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (mainEl) mainEl.removeEventListener('scroll', handleScroll);
      window.removeEventListener('scroll', handleScroll);
    };
  }, [user]);

  const scrollToTop = () => {
    if (mainRef.current) {
      mainRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  useEffect(() => {
    const settingsRef = ref(db, 'settings/app');
    const marketsRef = ref(db, 'settings/markets');
    const productsRef = ref(db, 'products');
    const connectedRef = ref(db, ".info/connected");

    const unsubSettings = onCachedValue(settingsRef, 'settings_app', (snapshot) => {
      if (snapshot.exists()) setSettings({...DEFAULT_SETTINGS, ...snapshot.val()});
    });

    const unsubProducts = onCachedValue(productsRef, 'products', (snapshot, isCached) => {
      if (snapshot.exists()) {
        const data = snapshot.val();
        const prods = Object.keys(data).map(key => {
          const item = data[key];
          let name = typeof item === 'string' ? item : item?.name || '';
          if (typeof name === 'object' && name !== null) name = name.name || String(name);
          return {
            id: key,
            name: String(name),
            category: item?.category || 'Uncategorized',
            order: item?.order || 0
          };
        }).sort((a, b) => (a.order || 0) - (b.order || 0));
        setProducts(prods);
      } else if (!isCached && user?.role === 'admin') {
        // Initialize default products from constants ONLY on admin session via atomic transaction
        import('./constants').then(constants => {
          const updates: any = {};
          const addCat = (items: string[], cat: string) => {
            items.forEach((name, idx) => {
              const id = `prod_${cat.toLowerCase()}_${idx + 1}`;
              updates[id] = { name, category: cat };
            });
          };
          addCat(constants.PRODUCTS_FACIAL, 'Facial');
          addCat(constants.PRODUCTS_KITCHEN, 'Kitchen');
          addCat(constants.PRODUCTS_TOILET, 'Toilet');
          addCat(constants.PRODUCTS_DOLPHIN, 'Dolphin');

          runTransaction(productsRef, (current) => {
            if (current) return;
            return updates;
          }).catch(() => {});
        });
      }
    });

    const unsubMarkets = onCachedValue(marketsRef, 'settings_markets', (snapshot) => {
      const systemMarkets = INITIAL_MARKETS.map(name => ({ name, createdBy: 'system' }));
      const dbMarkets = snapshot.exists() ? Object.values(snapshot.val()).map((m: any) => {
        if (typeof m === 'string') return { name: m, createdBy: 'system' };
        if (m && typeof m === 'object') {
            let extractedName = m.name;
            if (typeof extractedName === 'object' && extractedName !== null) {
                extractedName = extractedName.name || String(extractedName);
            }
            return { name: extractedName, createdBy: m.createdBy || 'system' };
        }
        return { name: String(m), createdBy: 'system' };
      }) : [];

      const allCombined = [...systemMarkets, ...dbMarkets];

      if (user) {
        let filtered;
        if (user.role === 'admin') {
          filtered = allCombined;
        } else {
          filtered = allCombined.filter(m => m.createdBy === 'system' || m.createdBy === user.username);
        }
        const uniqueNames = Array.from(new Set(filtered.map(m => m.name).filter(n => typeof n === 'string' && n !== '[object Object]')));
        if (user.market) uniqueNames.push(user.market);
        if (Array.isArray(user.branches)) uniqueNames.push(...user.branches);
        INITIAL_MARKETS.forEach(im => {
          if (!uniqueNames.includes(im)) uniqueNames.push(im);
        });
        setMarkets(Array.from(new Set(uniqueNames.filter(Boolean))));
      }
    });

    const unsubConnected = onValue(connectedRef, (snap) => {
      const online = !!snap.val();
      setIsConnected(online);
      if (online) {
        flushOfflineOutbox().catch(() => {});
      }
    });
    return () => { unsubSettings(); unsubProducts(); unsubMarkets(); unsubConnected(); };
  }, [user?.username, user?.role]);

  useEffect(() => {
    if (user?.role === 'admin') {
      void registerTrustedAdminDevice();
    }
  }, [user?.role, user?.key]);

  useEffect(() => {
    if (!user || user.key === 'admin_root') return;
    if (!user.key) return;

    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    let knownBoundDeviceId = user.boundDeviceId || null;

    (async () => {
      const currentDeviceId = user.role !== 'admin' ? await getOrCreatePersistentDeviceId() : null;
      const currentDeviceInfo = user.role !== 'admin' ? getDeviceReadableInfo() : null;
      const currentHardwareSignature = user.role !== 'admin' ? await computeHardwareSignature() : null;
      const initialTrustedAdmin =
        user.role !== 'admin' && currentDeviceId
          ? await isCurrentDeviceTrustedAdmin(currentDeviceId)
          : false;
      if (disposed) return;

      const userRef = ref(db, `users/${user.key}`);
      unsubscribe = onValue(userRef, (snapshot) => {
        if (!snapshot.exists()) {
          if (user.role !== 'admin') {
            localStorage.removeItem('soft_rose_user');
            setUser(null);
          }
          return;
        }

        const updatedData: User = { ...snapshot.val(), key: user.key };
        const isTrustedDevice = initialTrustedAdmin || isTrustedAdminLocalSync();

        if (updatedData.role !== 'admin' && currentDeviceId && !isTrustedDevice) {
          if (updatedData.boundDeviceId && updatedData.boundDeviceId !== currentDeviceId) {
            localStorage.removeItem('soft_rose_user');
            setUser(null);
            appAlert('تم تسجيل الخروج لأن هذا الحساب تم ربطه بهاتف آخر.');
            return;
          }

          if (!updatedData.boundDeviceId) {
            if (knownBoundDeviceId) {
              // Admin manually reset this employee's bound device -> end old session immediately
              localStorage.removeItem('soft_rose_user');
              setUser(null);
              appAlert('تم إعادة ضبط الهاتف المرتبط بحسابك من قبل الإدارة. يرجى تسجيل الدخول مجدداً.');
              return;
            }
            // Legacy pre-update open session: atomically claim current device + hardware signature
            runTransaction(userRef, (current) => {
              if (!current) return current;
              if (current.boundDeviceId && current.boundDeviceId !== currentDeviceId) return;
              return {
                ...current,
                boundDeviceId: currentDeviceId,
                boundDeviceInfo: currentDeviceInfo,
                boundDeviceAt: current.boundDeviceAt || Date.now(),
                boundHardwareSignature: current.boundHardwareSignature || currentHardwareSignature
              };
            }).catch(() => {});
          } else {
            knownBoundDeviceId = updatedData.boundDeviceId;
            if (!updatedData.boundHardwareSignature && currentHardwareSignature) {
              // Backfill missing hardware signature on active bound session
              runTransaction(userRef, (current) => {
                if (!current || current.boundDeviceId !== currentDeviceId || current.boundHardwareSignature) return current;
                return {
                  ...current,
                  boundHardwareSignature: currentHardwareSignature
                };
              }).catch(() => {});
            }
          }
        }

        setUser(prev => {
          if (!prev) return updatedData;
          const permsChanged = JSON.stringify(prev.permissions) !== JSON.stringify(updatedData.permissions);
          const roleChanged = prev.role !== updatedData.role;
          const nameChanged = prev.name !== updatedData.name;
          const usernameChanged = prev.username !== updatedData.username;
          const marketChanged = (prev as any).market !== (updatedData as any).market;
          const branchesChanged = JSON.stringify((prev as any).branches) !== JSON.stringify((updatedData as any).branches);
          const canViewAllChanged = Boolean(prev.canViewAllSales) !== Boolean(updatedData.canViewAllSales);
          const archivedChanged = Boolean(prev.isArchived) !== Boolean(updatedData.isArchived);
          const bottomOrderChanged = JSON.stringify(prev.bottomBarOrder) !== JSON.stringify(updatedData.bottomBarOrder);
          const bottomHiddenChanged = JSON.stringify(prev.bottomBarHidden) !== JSON.stringify(updatedData.bottomBarHidden);
          const deviceChanged =
            prev.boundDeviceId !== updatedData.boundDeviceId ||
            prev.boundDeviceInfo !== updatedData.boundDeviceInfo ||
            prev.boundHardwareSignature !== updatedData.boundHardwareSignature;
          if (
            permsChanged ||
            roleChanged ||
            nameChanged ||
            usernameChanged ||
            marketChanged ||
            branchesChanged ||
            canViewAllChanged ||
            archivedChanged ||
            bottomOrderChanged ||
            bottomHiddenChanged ||
            deviceChanged
          ) {
            try {
              localStorage.setItem('soft_rose_user', JSON.stringify(updatedData));
            } catch (e) {}
            return updatedData;
          }
          return prev;
        });
      });
    })();

    return () => {
      disposed = true;
      if (unsubscribe) unsubscribe();
    };
  }, [user?.key]);

  // عداد طلبات إضافة هاتف جديد المعلقة للظهور في شارة القائمة الجانبية للأدمن فقط
  useEffect(() => {
    if (!user || user.role !== 'admin') {
      setPendingDeviceRequestsCount(0);
      return;
    }
    const reqsRef = ref(db, 'device_requests');
    const unsub = onCachedValue(reqsRef, 'device_requests', (snapshot) => {
      if (!snapshot.exists()) {
        setPendingDeviceRequestsCount(0);
        return;
      }
      const data = snapshot.val() || {};
      const pendingCount = Object.values(data).filter((r: any) => r && r.status === 'pending').length;
      setPendingDeviceRequestsCount(pendingCount);
    });
    return () => unsub();
  }, [user?.role]);

  // عداد طلبات الإجازات المعلقة للظهور في شارة القائمة الجانبية للأدمن فقط
  useEffect(() => {
    if (!user || user.role !== 'admin') {
      setPendingLeaveRequestsCount(0);
      return;
    }
    const reqsRef = ref(db, 'leave_requests');
    const unsub = onCachedValue(reqsRef, 'leave_requests', (snapshot) => {
      if (!snapshot.exists()) {
        setPendingLeaveRequestsCount(0);
        return;
      }
      const data = snapshot.val() || {};
      const pendingCount = Object.values(data).filter((r: any) => r && r.status === 'pending').length;
      setPendingLeaveRequestsCount(pendingCount);
    });
    return () => unsub();
  }, [user?.role]);

  // التحقق مما إذا كان الحساب له مبيعات أو تارجت مسجل باسمه
  useEffect(() => {
    if (!user || user.role === 'admin') return;
    const normName = (user.name || '').trim().toLowerCase();
    const normUser = (user.username || '').trim().toLowerCase();
    const isUserMena = isMenaAhmed(user.name) || isMenaAhmed(user.username);

    let hasTarget = false;
    let hasSale = false;

    const updateStatus = () => {
      setUserHasSalesOrTarget(hasTarget || hasSale);
    };

    const unsubTargets = onCachedValue(ref(db, 'targets'), 'targets', (snap) => {
      hasTarget = false;
      if (snap.exists()) {
        const val = snap.val();
        Object.values(val || {}).forEach((t: any) => {
          const tName = (t?.employeeName || '').trim().toLowerCase();
          const tUid = (t?.userId || '').trim().toLowerCase();
          const isTargetMena = isMenaAhmed(tName) || isMenaAhmed(tUid);
          if (
            (isUserMena && isTargetMena) ||
            (normName && (tName === normName || normalizeArabicText(tName) === normalizeArabicText(normName))) ||
            (normUser && (tName === normUser || tUid === normUser || normalizeArabicText(tName) === normalizeArabicText(normUser))) ||
            (user.key && t?.userId === user.key)
          ) {
            if (Number(t?.finalTarget || t?.targetAmount || 0) > 0) {
              hasTarget = true;
            }
          }
        });
      }
      updateStatus();
    });

    const recentSalesQuery = query(
      ref(db, 'sales'),
      orderByChild('timestamp'),
      startAt(getSalesRecentCutoffMs())
    );
    const unsubSales = onCachedValue(recentSalesQuery, 'sales_recent', (snap) => {
      hasSale = false;
      if (snap.exists()) {
        const val = snap.val();
        for (const k of Object.keys(val || {})) {
          const s = val[k];
          const sEmp = (s?.employeeName || '').trim().toLowerCase();
          const sUsr = (s?.username || '').trim().toLowerCase();
          const isSaleMena = isMenaAhmed(sEmp) || isMenaAhmed(sUsr);
          if (
            (isUserMena && isSaleMena) ||
            (normName && (sEmp === normName || sUsr === normName || normalizeArabicText(sEmp) === normalizeArabicText(normName))) ||
            (normUser && (sEmp === normUser || sUsr === normUser || normalizeArabicText(sEmp) === normalizeArabicText(normUser)))
          ) {
            hasSale = true;
            break;
          }
        }
      }
      updateStatus();
    });

    return () => {
      unsubTargets();
      unsubSales();
    };
  }, [user?.key, user?.name, user?.username, user?.role]);

  useEffect(() => {
    if (!user) return;
    setWelcomeToast(`مرحباً ${user.name}`);
    const timer = setTimeout(() => setWelcomeToast(null), 3000);

    void startActivitySession(user);

    const safeKey = user.username.replace(/[.#$/[\]]/g, "_");
    const userStatusRef = ref(db, `status/${safeKey}`);
    set(userStatusRef, { online: true, connectedAt: serverTimestamp(), lastSeen: serverTimestamp(), name: user.name, username: user.username });
    onDisconnect(userStatusRef).set({ online: false, lastSeen: serverTimestamp(), name: user.name, username: user.username });

    const fetchNotifs = () => {
        const unsubUser = onValue(ref(db, `notifications/${user.username}`), (snapshot) => {
            const data = snapshot.val();
            const list = data ? Object.keys(data).map(key => ({ id: key, notifPath: `notifications/${user.username}/${key}`, ...data[key] })) : [];
            setNotifications(prev => {
                const others = prev.filter(n => n.type === 'admin_alert');
                const newAll = [...others, ...list].sort((a,b) => b.timestamp - a.timestamp);
                setUnreadCount(newAll.filter(n => !n.isRead).length);
                return newAll;
            });
        });

        let unsubAdmin = () => {};
        if (user.role === 'admin') {
            unsubAdmin = onValue(ref(db, `notifications/admin_alerts`), (snapshot) => {
                const data = snapshot.val();
                const list = data ? Object.keys(data).map(key => ({ id: key, notifPath: `notifications/admin_alerts/${key}`, type: 'admin_alert', ...data[key] })) : [];
                setNotifications(prev => {
                    const others = prev.filter(n => n.type !== 'admin_alert');
                    const newAll = [...others, ...list].sort((a,b) => b.timestamp - a.timestamp);
                    setUnreadCount(newAll.filter(n => !n.isRead).length);
                    return newAll;
                });
            });
        }
        return () => { unsubUser(); unsubAdmin(); };
    };
    const unsubNotifs = fetchNotifs();

    return () => { clearTimeout(timer); unsubNotifs(); };
  }, [user?.username]);

  const handleLogout = async () => {
    await endActivitySession();
    if (user) {
        const safeKey = user.username.replace(/[.#$/[\]]/g, "_");
        await set(ref(db, `status/${safeKey}`), { online: false, lastSeen: serverTimestamp(), name: user.name, username: user.username });
    }
    localStorage.removeItem('soft_rose_user');
    setUser(null);
    setCurrentView('sales');
    setActiveTabHighlight('sales');
    setMountedViews(['sales']);
    setNotifications([]);
    setUnreadCount(0);
    setSelectedNotif(null);
    setShowNotifDropdown(false);
    setUserHasSalesOrTarget(false);
  };

  const markAsRead = (id: string) => {
    if (!user) return;
    const notif = notifications.find(n => n.id === id);
    if (notif && notif.notifPath) {
        update(ref(db, notif.notifPath), { isRead: true });
    } else {
        update(ref(db, `notifications/${user.username}/${id}`), { isRead: true });
    }
  };

  const deleteNotif = (id: string) => {
    if (!user) return;
    const notif = notifications.find(n => n.id === id);
    if (notif && notif.notifPath) {
        remove(ref(db, notif.notifPath));
    } else {
        remove(ref(db, `notifications/${user.username}/${id}`));
    }
    setSelectedNotif(null);
  };

  const openWhatsApp = () => {
    if (settings.whatsappNumber) {
      window.open(`https://wa.me/${settings.whatsappNumber}`, '_blank');
    } else {
      appAlert("رقم الواتساب غير مسجل في الإعدادات");
    }
  };

  const navigateToView = useCallback((view: string, opts?: { addLeaveTrigger?: number; comparisonTrigger?: number; highlightId?: string | null }) => {
    setActiveTabHighlight(view);
    setIsSidebarOpen(false);
    if (opts?.highlightId !== undefined) setHighlightSaleId(opts.highlightId);
    if (opts?.addLeaveTrigger !== undefined) setOpenAddLeaveTrigger(opts.addLeaveTrigger);
    if (opts?.comparisonTrigger !== undefined) setOpenComparisonTrigger(opts.comparisonTrigger);
    setMountedViews(prev => [...prev.filter(v => v !== view), view].slice(-2));
    setCurrentView(view);
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, []);

  const handleCloseSidebar = useCallback(() => {
    setIsSidebarOpen(false);
  }, []);

  const sidebarSetView = useCallback((view: string) => {
    navigateToView(view);
  }, [navigateToView]);

  const visibleBottomNavItems = useMemo(() => {
    if (!user) return [];
    const isAdmin = user.role === 'admin';
    const isCoordinatorAccount = !isAdmin && (
      user.role === 'coordinator' ||
      user.role === 'merchandiser' ||
      (!userHasSalesOrTarget && user.permissions?.showDailySales === false)
    );

    const adminItems = [
      {
        id: 'admin_salesLog',
        label: 'سجل المبيعات',
        icon: FileText,
        isActive: activeTabHighlight === 'salesLog' && !isSidebarOpen,
        onClick: () => navigateToView('salesLog')
      },
      {
        id: 'admin_competitorReports',
        label: 'اسعار',
        icon: BarChart2,
        isActive: activeTabHighlight === 'competitorReports' && !openComparisonTrigger && !isSidebarOpen,
        onClick: () => navigateToView('competitorReports', { comparisonTrigger: 0 })
      },
      {
        id: 'admin_leaveBalance',
        label: 'رصيد الاجازات',
        icon: CalendarOff,
        isActive: activeTabHighlight === 'leaveBalance' && !openAddLeaveTrigger && !isSidebarOpen,
        onClick: () => navigateToView('leaveBalance', { addLeaveTrigger: 0 })
      },
      {
        id: 'admin_addLeave',
        label: 'تسجيل اجازه',
        icon: CalendarPlus,
        isActive: activeTabHighlight === 'leaveBalance' && Boolean(openAddLeaveTrigger) && !isSidebarOpen,
        onClick: () => navigateToView('leaveBalance', { addLeaveTrigger: Date.now() })
      },
      {
        id: 'admin_attendance',
        label: 'تسجيل حضور',
        icon: UserCheck,
        isActive: activeTabHighlight === 'attendance' && !isSidebarOpen,
        onClick: () => navigateToView('attendance')
      },
      {
        id: 'admin_priceComparison',
        label: 'مقارنه سعر',
        icon: Scale,
        isActive: activeTabHighlight === 'competitorReports' && Boolean(openComparisonTrigger) && !isSidebarOpen,
        onClick: () => navigateToView('competitorReports', { comparisonTrigger: Date.now() })
      }
    ];

    const employeeAllItems = [
      {
        id: 'sales',
        label: 'المبيعات',
        icon: ShoppingCart,
        isActive: activeTabHighlight === 'sales' && !isSidebarOpen,
        onClick: () => navigateToView('sales')
      },
      {
        id: 'salesLog',
        label: 'سجل بيع',
        icon: FileText,
        isActive: activeTabHighlight === 'salesLog' && !isSidebarOpen,
        onClick: () => navigateToView('salesLog')
      },
      {
        id: 'competitorPrices',
        label: 'الاسعار',
        icon: TrendingUp,
        isActive: activeTabHighlight === 'competitorPrices' && !isSidebarOpen,
        onClick: () => navigateToView('competitorPrices')
      },
      {
        id: 'leaveBalance',
        label: 'الاجازات',
        icon: CalendarOff,
        isActive: activeTabHighlight === 'leaveBalance' && !isSidebarOpen,
        onClick: () => navigateToView('leaveBalance', { addLeaveTrigger: 0 })
      },
      {
        id: 'customerFeedback',
        label: 'الشكاوي',
        icon: MessageSquareQuote,
        isActive: activeTabHighlight === 'customerFeedback' && !isSidebarOpen,
        onClick: () => navigateToView('customerFeedback')
      },
      {
        id: 'attendance',
        label: 'تسجيل حضور',
        icon: UserCheck,
        isActive: activeTabHighlight === 'attendance' && !isSidebarOpen,
        onClick: () => navigateToView('attendance')
      },
      {
        id: 'menu',
        label: 'القائمه',
        icon: Menu,
        isActive: isSidebarOpen,
        onClick: () => setIsSidebarOpen(prev => !prev)
      }
    ];

    const basePool = isAdmin ? adminItems : employeeAllItems;
    const savedOrder = isAdmin
      ? (user.bottomBarOrder || settings.adminBottomBarOrder || [])
      : (user.bottomBarOrder || []);
    const defaultOrder = basePool.map(i => i.id);
    const mergedOrder = [
      ...savedOrder.filter(id => defaultOrder.includes(id)),
      ...defaultOrder.filter(id => !savedOrder.includes(id))
    ];

    const orderedItems = mergedOrder
      .map(id => basePool.find(i => i.id === id)!)
      .filter(Boolean);

    return orderedItems.filter(item => {
      if (isAdmin) {
        const hidden = user.bottomBarHidden || settings.adminBottomBarHidden || [];
        return !hidden.includes(item.id);
      }
      if (user.bottomBarHidden) {
        return !user.bottomBarHidden.includes(item.id);
      }
      if (isCoordinatorAccount) {
        return item.id !== 'sales' && item.id !== 'salesLog';
      } else {
        return item.id !== 'competitorPrices';
      }
    });
  }, [user, userHasSalesOrTarget, activeTabHighlight, isSidebarOpen, openComparisonTrigger, openAddLeaveTrigger, settings.adminBottomBarOrder, settings.adminBottomBarHidden, navigateToView]);

  return (
    <>
    {!user ? (
      <Login onLogin={setUser} theme={theme} />
    ) : (
    <div className="bg-slate-950 text-white min-h-screen flex flex-col overflow-hidden relative selection:bg-blue-500/30">
      {/* خلفيات إضاءة نيون هادئة متوهجة تبرز وتدعم تأثير الزجاج المصنفر الشفاف Glassmorphism */}
      <div className="hidden md:block fixed inset-0 pointer-events-none z-0 overflow-hidden">
        <div className="absolute -top-32 -right-32 w-96 h-96 bg-blue-600/20 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute top-1/3 left-1/4 w-[500px] h-[500px] bg-blue-500/15 rounded-full blur-[100px] pointer-events-none" />
        <div className="absolute -bottom-32 -left-32 w-96 h-96 bg-indigo-600/20 rounded-full blur-3xl pointer-events-none" />
      </div>

      {welcomeToast && (
        <div className="fixed top-5 left-1/2 -translate-x-1/2 z-[200] backdrop-blur-xl bg-slate-900/65 px-6 py-3 rounded-2xl border border-blue-500/40 shadow-[0_0_20px_rgba(59,130,246,0.35)] font-bold flex items-center gap-2 toast-in text-white transition-all duration-300">
            <Sparkles size={18} className="text-blue-400" />
            {welcomeToast}
        </div>
      )}

      {settings.tickerEnabled && (
        <div className={`${isSidebarOpen ? 'hidden' : 'block'} app-top-ticker backdrop-blur-xl bg-slate-900/65 text-yellow-300 py-1.5 overflow-hidden whitespace-nowrap border-b border-blue-500/40 shadow-[0_0_20px_rgba(59,130,246,0.35)] z-50 transition-all duration-300`}>
           <div className="animate-marquee inline-block px-4 font-bold">{settings.tickerText}</div>
        </div>
      )}

      <header className={`${isSidebarOpen ? 'hidden md:flex' : 'flex'} app-main-header sticky top-0 z-40 px-2 py-2.5 sm:p-3 md:p-4 justify-between items-center backdrop-blur-xl bg-slate-900/65 border-b border-blue-500/40 shadow-[0_0_20px_rgba(59,130,246,0.35)] text-white transition-all duration-300 shrink-0 gap-1 sm:gap-2`}>
        <div className="flex items-center gap-1.5 sm:gap-2 md:gap-4 shrink-0">
            <button onClick={() => setIsSidebarOpen(!isSidebarOpen)} className="relative md:hidden p-1.5 sm:p-2 rounded-xl hover:bg-blue-500/20 text-white transition-all duration-300 border border-transparent hover:border-blue-500/40 shrink-0">
                {isSidebarOpen ? <X size={22} className="sm:w-6 sm:h-6" /> : <Menu size={22} className="sm:w-6 sm:h-6" />}
                {!isSidebarOpen && user.role === 'admin' && (pendingDeviceRequestsCount + pendingLeaveRequestsCount) > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 bg-red-600 text-white text-[9px] font-black min-w-[16px] h-4 px-1 flex items-center justify-center rounded-full shadow-[0_0_8px_rgba(239,68,68,0.9)]">
                        {pendingDeviceRequestsCount + pendingLeaveRequestsCount}
                    </span>
                )}
            </button>
            <h1 className="text-[15px] sm:text-lg md:text-2xl font-black sm:font-bold whitespace-nowrap text-white drop-shadow-[0_0_12px_rgba(59,130,246,0.4)] shrink-0">
                <span className="sm:hidden">
                    {/^soft\s*rose/i.test(settings.appName || '') && (settings.appName || '').trim().length > 12 ? 'SoftRose' : settings.appName}
                </span>
                <span className="hidden sm:inline">{settings.appName}</span>
            </h1>
        </div>

        {/* زر تثبيت ما بين Soft Rose وزر المراسلة في نسخة الهاتف والكمبيوتر */}
        <div className="flex items-center justify-center shrink-0">
            <button
                onClick={() => setShowInstallModal(true)}
                className="px-2 sm:px-3 md:px-4 py-1.5 md:py-2 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white font-bold text-[11px] sm:text-xs md:text-sm flex items-center gap-1 sm:gap-1.5 shadow-[0_0_15px_rgba(6,182,212,0.4)] hover:shadow-[0_0_22px_rgba(6,182,212,0.65)] border border-cyan-400/40 transition-all duration-300 active:scale-95 cursor-pointer whitespace-nowrap"
                title="تثبيت التطبيق على الجهاز"
            >
                <Download size={14} className="shrink-0 sm:w-4 sm:h-4" />
                <span>تثبيت</span>
            </button>
        </div>
        
        <div className="flex items-center gap-0.5 sm:gap-2 md:gap-4 shrink-0">
            {/* زر الواتساب */}
            <button onClick={openWhatsApp} className="p-1.5 sm:p-2 md:p-2.5 rounded-xl hover:bg-green-500/20 text-green-400 hover:text-green-300 transition-all duration-300 border border-transparent hover:border-green-500/40 hover:shadow-[0_0_15px_rgba(34,197,94,0.35)]" title="واتساب الدعم">
                <MessageCircle size={19} className="sm:w-[22px] sm:h-[22px]" />
            </button>

            <div className="relative">
                <button onClick={() => {
        setShowNotifDropdown(!showNotifDropdown);
        if (!showNotifDropdown && user.role === 'admin') {
            // mark all as read
            notifications.filter(n => !n.isRead).forEach(n => {
                if (n.notifPath) update(ref(db, n.notifPath), { isRead: true });
            });
            setUnreadCount(0);
        }
    }} className="relative p-1.5 sm:p-2 md:p-2.5 rounded-xl hover:bg-blue-500/20 text-blue-300 hover:text-white transition-all duration-300 border border-transparent hover:border-blue-500/40">
                    <Bell size={19} className="sm:w-5 sm:h-5" />
                    {unreadCount > 0 && <span className="absolute top-0.5 right-0.5 sm:top-1 sm:right-1 bg-red-600 text-white text-[10px] w-4 h-4 flex items-center justify-center rounded-full shadow-[0_0_8px_rgba(239,68,68,0.8)]">{unreadCount}</span>}
                </button>
                {showNotifDropdown && (
                    <div className="absolute left-0 mt-2 w-72 md:w-80 backdrop-blur-xl bg-slate-900/65 text-white rounded-3xl shadow-[0_0_20px_rgba(59,130,246,0.35)] border border-blue-500/40 overflow-hidden z-[60] transition-all duration-300">
                        <div className="p-4 backdrop-blur-xl bg-slate-900/80 border-b border-blue-500/30 flex justify-between items-center">
                            <h3 className="font-bold text-sm text-blue-300">الإشعارات</h3>
                        </div>
                        <div className="max-h-80 overflow-y-auto custom-scrollbar">
                            {notifications.length === 0 ? (
                                <div className="p-10 text-center opacity-40 italic text-sm text-white">لا توجد إشعارات</div>
                            ) : (
                                notifications.map(n => (
                                    <div 
                                      key={n.id} 
                                      onClick={() => { 
                                          markAsRead(n.id!); 
                                          setShowNotifDropdown(false); 
                                          if (n.saleId || n.actionType === 'comment') {
                                              navigateToView('salesLog', { highlightId: n.saleId || undefined });
                                          } else if (n.actionType === 'prices' && user.role === 'admin') {
                                              navigateToView('competitorReports');
                                          } else if (n.actionType === 'device_request' && user.role === 'admin') {
                                              navigateToView('settings');
                                          } else {
                                              setSelectedNotif(n);
                                          }
                                      }}
                                      className={`p-4 border-b border-blue-500/20 last:border-0 hover:bg-blue-500/15 cursor-pointer transition-all duration-200 ${!n.isRead ? 'bg-blue-600/20' : ''}`}
                                    >
                                        <div className="font-bold text-sm text-blue-400 mb-1">{n.sender || 'System'}</div>
                                        <div className="text-xs text-white opacity-80 mb-2">{n.message}</div>
                                        <div className="flex justify-between items-center text-[9px] opacity-40">
                                            <span>{n.dateString || new Date(n.timestamp).toLocaleDateString('ar-EG')}</span>
                                            <span>{n.timeString || new Date(n.timestamp).toLocaleTimeString('ar-EG')}</span>
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                )}
            </div>
            
            <button onClick={handleLogout} className="text-red-400 hover:text-red-300 p-1.5 sm:p-2 md:p-2.5 rounded-xl hover:bg-red-500/20 transition-all duration-300 border border-transparent hover:border-red-500/40 hover:shadow-[0_0_15px_rgba(239,68,68,0.35)]">
                <LogOut size={19} className="sm:w-5 sm:h-5" />
            </button>
        </div>
      </header>

      {/* نافذة تثبيت التطبيق وتعليمات التسطيب (PWA & Download) */}
      {showInstallModal && (
        <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto my-auto">
          <div className="backdrop-blur-xl bg-slate-900/95 border border-cyan-500/40 shadow-[0_0_30px_rgba(6,182,212,0.35)] w-full max-w-xl rounded-3xl p-5 md:p-6 text-white transition-all duration-300 animate-in zoom-in-95 my-auto max-h-[90vh] overflow-y-auto custom-scrollbar">
            {/* رأس النافذة */}
            <div className="flex justify-between items-center border-b border-white/10 pb-4 mb-5">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-2xl bg-cyan-500/20 border border-cyan-400/40 text-cyan-300">
                  <Smartphone size={24} />
                </div>
                <div>
                  <h3 className="text-lg md:text-xl font-black text-white">تثبيت تطبيق {settings.appName}</h3>
                  <p className="text-xs text-cyan-300/80 font-bold">يعمل كتطبيق أصلي (Native App) على الهاتف والكمبيوتر</p>
                </div>
              </div>
              <button
                onClick={() => setShowInstallModal(false)}
                className="p-2 rounded-full bg-white/5 hover:bg-white/15 text-white/70 hover:text-white transition cursor-pointer"
              >
                <X size={20} />
              </button>
            </div>

            {/* زر داون لود (يفتح رابط الملف المدخل في إعدادات التطبيق) وأسفله زر تثبيت التطبيق */}
            <div className="bg-slate-950/70 border border-cyan-500/30 rounded-2xl p-4 mb-5 space-y-3">
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  onClick={handleDownloadAppClick}
                  className="w-full py-3.5 px-5 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black text-sm md:text-base flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(16,185,129,0.4)] hover:shadow-[0_0_25px_rgba(16,185,129,0.65)] border border-emerald-400/40 transition-all active:scale-95 cursor-pointer"
                >
                  <Download size={20} />
                  <span>داون لود (Download)</span>
                </button>

                <button
                  id="download-install-btn"
                  type="button"
                  onClick={handleInstallAppButtonClick}
                  className="w-full py-3.5 px-5 rounded-2xl bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-500 hover:to-emerald-500 text-white font-black text-sm md:text-base flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(34,197,94,0.4)] hover:shadow-[0_0_25px_rgba(34,197,94,0.65)] border border-green-400/40 transition-all active:scale-95 cursor-pointer"
                >
                  <Smartphone size={20} />
                  <span>تثبيت التطبيق</span>
                </button>
              </div>

              {isPWAInstalled && (
                <div className="flex items-center justify-center gap-2 text-xs font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 py-2 px-3 rounded-xl">
                  <CheckCircle2 size={16} />
                  <span>التطبيق مثبت بالفعل ويعمل بوضع التطبيق الأصلي</span>
                </div>
              )}
            </div>

            {/* تعليمات تسطيب النسخة لجميع الأنظمة */}
            <div className="space-y-3.5 text-right">
              <h4 className="font-black text-sm md:text-base text-cyan-300 flex items-center gap-2">
                <span>📋</span>
                <span>تعليمات تسطيب النسخة على جميع الأجهزة:</span>
              </h4>

              {/* أندرويد */}
              <div className="bg-slate-800/70 border border-white/10 rounded-2xl p-4 space-y-2">
                <div className="flex items-center gap-2 font-black text-emerald-400 text-sm">
                  <Smartphone size={18} />
                  <span>1. هواتف أندرويد (Android):</span>
                </div>
                <ol className="text-xs md:text-sm text-gray-200 space-y-1.5 list-decimal list-inside leading-relaxed font-semibold">
                  <li>اضغط على زر <strong className="text-emerald-300">داون لود</strong> بالأعلى لتحميل وتثبيت التطبيق مباشرة، أو اضغط على <strong className="text-cyan-300">تثبيت مباشر الآن</strong> إن ظهر لك.</li>
                  <li>أو من متصفح <strong>Google Chrome</strong> اضغط على القائمة الجانبية <strong>(⋮)</strong> أعلى الشاشة.</li>
                  <li>اختر <strong>"تثبيت التطبيق" (Install App)</strong> أو <strong>"الإضافة إلى الشاشة الرئيسية"</strong> ثم اضغط <strong>تثبيت</strong>.</li>
                </ol>
              </div>

              {/* آيفون وآيباد */}
              <div className="bg-slate-800/70 border border-white/10 rounded-2xl p-4 space-y-2">
                <div className="flex items-center gap-2 font-black text-blue-400 text-sm">
                  <Share2 size={18} />
                  <span>2. هواتف آيفون وآيباد (iPhone / iOS):</span>
                </div>
                <ol className="text-xs md:text-sm text-gray-200 space-y-1.5 list-decimal list-inside leading-relaxed font-semibold">
                  <li>افتح النظام من متصفح <strong>Safari</strong> على جهاز الآيفون.</li>
                  <li>اضغط على زر <strong>المشاركة (Share)</strong> <span className="inline-block px-1.5 py-0.5 bg-white/10 rounded text-[11px]">⬆️</span> في الشريط السفلي للمتصفح.</li>
                  <li>مرر للأسفل واختر <strong>"إضافة إلى الصفحة الرئيسية" (Add to Home Screen)</strong> <PlusSquare size={14} className="inline text-blue-300" />.</li>
                  <li>اضغط على <strong>"إضافة" (Add)</strong> في أعلى الشاشة ليظهر التطبيق كأيقونة مستقلة.</li>
                </ol>
              </div>

              {/* ويندوز وماك */}
              <div className="bg-slate-800/70 border border-white/10 rounded-2xl p-4 space-y-2">
                <div className="flex items-center gap-2 font-black text-purple-400 text-sm">
                  <Monitor size={18} />
                  <span>3. أجهزة الكمبيوتر (Windows & Mac):</span>
                </div>
                <ol className="text-xs md:text-sm text-gray-200 space-y-1.5 list-decimal list-inside leading-relaxed font-semibold">
                  <li>اضغط على زر <strong className="text-emerald-300">داون لود</strong> بالأعلى أو زر <strong className="text-cyan-300">تثبيت مباشر الآن</strong>.</li>
                  <li>أو من شريط العنوان أعلى متصفح <strong>Chrome</strong> أو <strong>Edge</strong> اضغط على أيقونة التثبيت <span className="inline-block px-1.5 py-0.5 bg-white/10 rounded text-[11px]">🖥️⬇️</span> الموجودة بجانب رابط الموقع.</li>
                  <li>اضغط على <strong>"تثبيت" (Install)</strong> ليتم إنشاء اختصار للتطبيق على سطح المكتب يعمل في نافذة مستقلة تماماً.</li>
                </ol>
              </div>
            </div>

            <button
              onClick={() => setShowInstallModal(false)}
              className="mt-5 w-full py-3 rounded-2xl bg-white/10 hover:bg-white/15 text-white font-bold text-sm transition cursor-pointer border border-white/10"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}

      {/* نافذة تفاصيل الإشعار */}
      {selectedNotif && (
        <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/70 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto my-auto">
          <div className="backdrop-blur-xl bg-slate-900/65 border border-blue-500/40 shadow-[0_0_20px_rgba(59,130,246,0.35)] w-full max-w-md rounded-3xl p-6 transition-all duration-300 animate-in zoom-in-95 my-auto">
            <div className="flex justify-between items-center mb-6">
              <div className="flex items-center gap-2">
                <Bell className="text-blue-400" size={20} />
                <h3 className="font-bold text-white">تفاصيل الإشعار</h3>
              </div>
              <button onClick={() => setSelectedNotif(null)} className="text-white/60 hover:text-white transition-colors"><X size={20}/></button>
            </div>
            <div className="mb-8">
              <div className="text-xs font-black opacity-60 uppercase mb-2 text-blue-300">المرسل: {selectedNotif.sender || 'System'}</div>
              <div className="bg-slate-900/60 p-4 rounded-2xl border border-blue-500/30 text-sm leading-relaxed text-gray-200 mb-4 shadow-inner">
                {selectedNotif.message}
              </div>
              {selectedNotif.dateString && (
                  <div className="flex justify-between items-center text-[10px] opacity-60 uppercase font-black bg-slate-950/60 border border-blue-500/20 p-3 rounded-xl">
                      <span>التاريخ: {selectedNotif.dateString}</span>
                      <span>الساعة: {selectedNotif.timeString}</span>
                  </div>
              )}
            </div>
            {selectedNotif.saleId && (
              <button
                onClick={() => {
                  navigateToView('salesLog', { highlightId: selectedNotif.saleId! });
                  setSelectedNotif(null);
                }}
                className="w-full mb-3 bg-blue-600/90 hover:bg-blue-500 text-white py-3 rounded-xl font-bold flex items-center justify-center gap-2 transition-all duration-300 shadow-[0_0_15px_rgba(59,130,246,0.4)] hover:shadow-[0_0_25px_rgba(59,130,246,0.6)] border border-blue-400/40 text-xs"
              >
                <ExternalLink size={16} /> الذهاب إلى حركة البيع المحددة
              </button>
            )}
            <div className="flex gap-3">
              <button 
                onClick={() => {
                  navigator.clipboard.writeText(selectedNotif.message);
                  appAlert("تم النسخ بنجاح");
                }}
                className="flex-1 bg-white/10 hover:bg-white/20 py-3 rounded-xl font-bold flex items-center justify-center gap-2 transition-all duration-300 border border-white/10 hover:border-blue-400/30"
              >
                <Copy size={16}/> نسخ النص
              </button>
              <button 
                onClick={() => deleteNotif(selectedNotif.id!)}
                className="flex-1 bg-red-600/20 hover:bg-red-600 text-red-400 hover:text-white py-3 rounded-xl font-bold flex items-center justify-center gap-2 transition-all duration-300 border border-red-500/30 hover:shadow-[0_0_15px_rgba(239,68,68,0.4)]"
              >
                <Trash2 size={16}/> حذف الإشعار
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden relative z-10">
        {isSidebarOpen && (
            <div 
                className="fixed inset-0 bg-black/60 z-[80] md:hidden backdrop-blur-sm transition-opacity cursor-pointer"
                onClick={() => setIsSidebarOpen(false)}
            />
        )}
        <div className={`${isLeaveRequestsModalOpen ? 'hidden' : ''} fixed md:relative top-0 bottom-0 right-0 z-[90] h-full transition-transform duration-300 md:transform-none ${isSidebarOpen ? 'translate-x-0' : 'translate-x-full md:translate-x-0'}`}>
            <Sidebar 
                currentView={activeTabHighlight} 
                setView={sidebarSetView} 
                user={user} 
                theme={theme} 
                settings={settings} 
                onClose={handleCloseSidebar}
                pendingDeviceRequestsCount={pendingDeviceRequestsCount}
                pendingLeaveRequestsCount={pendingLeaveRequestsCount}
                containerClass="backdrop-blur-xl bg-slate-900/65 border-l border-blue-500/40 shadow-[0_0_20px_rgba(59,130,246,0.35)] h-full transition-all duration-300" 
            />
        </div>
        
        <main
            ref={mainRef}
            onClick={() => { if (isSidebarOpen) setIsSidebarOpen(false); }}
            className="flex-1 p-2 pb-20 md:p-4 md:pb-4 overflow-y-auto w-full z-10"
        >
            <div className="p-4 md:p-6 min-h-full rounded-2xl md:rounded-3xl bg-slate-900/85 border border-blue-500/40 shadow-[0_0_20px_rgba(59,130,246,0.35)]">
                {mountedViews.includes('sales') && (
                    <div className={currentView === 'sales' ? 'block' : 'hidden'} aria-hidden={currentView !== 'sales'}>
                        <SectionErrorBoundary sectionName="المبيعات اليومية">
                            <DailySales user={user} markets={markets} theme={theme} products={products} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('salesLog') && (
                    <div className={currentView === 'salesLog' ? 'block' : 'hidden'} aria-hidden={currentView !== 'salesLog'}>
                        <SectionErrorBoundary sectionName="سجل المبيعات">
                            <SalesLog user={user} markets={markets} theme={theme} products={products} highlightSaleId={highlightSaleId || undefined} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('inventoryReg') && (
                    <div className={currentView === 'inventoryReg' ? 'block' : 'hidden'} aria-hidden={currentView !== 'inventoryReg'}>
                        <SectionErrorBoundary sectionName="تسجيل المخزون">
                            <InventoryRegistration user={user} markets={markets} theme={theme} products={products} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('inventoryLog') && (
                    <div className={currentView === 'inventoryLog' ? 'block' : 'hidden'} aria-hidden={currentView !== 'inventoryLog'}>
                        <SectionErrorBoundary sectionName="سجل المخزون">
                            <InventoryLog user={user} markets={markets} theme={theme} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('competitorPrices') && (
                    <div className={currentView === 'competitorPrices' ? 'block' : 'hidden'} aria-hidden={currentView !== 'competitorPrices'}>
                        <SectionErrorBoundary sectionName="أسعار المنافسين">
                            <CompetitorPrices user={user} markets={markets} theme={theme} products={products} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('competitorReports') && (
                    <div className={currentView === 'competitorReports' ? 'block' : 'hidden'} aria-hidden={currentView !== 'competitorReports'}>
                        <SectionErrorBoundary sectionName="تقارير المنافسين">
                            <CompetitorReports user={user} markets={markets} theme={theme} products={products} openComparisonTrigger={openComparisonTrigger} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('productsRegistry') && (
                    <div className={currentView === 'productsRegistry' ? 'block' : 'hidden'} aria-hidden={currentView !== 'productsRegistry'}>
                        <SectionErrorBoundary sectionName="تسجيل الأصناف">
                            <ProductsRegistry user={user} theme={theme} products={products} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('customerFeedback') && (
                    <div className={currentView === 'customerFeedback' ? 'block' : 'hidden'} aria-hidden={currentView !== 'customerFeedback'}>
                        <SectionErrorBoundary sectionName="آراء وشكاوى العملاء">
                            <CustomerFeedbackComponent user={user} theme={theme} markets={markets} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('leaveBalance') && (
                    <div className={currentView === 'leaveBalance' ? 'block' : 'hidden'} aria-hidden={currentView !== 'leaveBalance'}>
                        <SectionErrorBoundary sectionName="رصيد الإجازات">
                            <LeaveBalanceComponent user={user} theme={theme} openAddLeaveTrigger={openAddLeaveTrigger} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {user.role === 'admin' && mountedViews.includes('leaveRequests') && (
                    <div className={currentView === 'leaveRequests' ? 'block' : 'hidden'} aria-hidden={currentView !== 'leaveRequests'}>
                        <SectionErrorBoundary sectionName="طلبات الإجازات">
                            <LeaveRequests user={user} theme={theme} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('attendance') && (
                    <div className={currentView === 'attendance' ? 'block' : 'hidden'} aria-hidden={currentView !== 'attendance'}>
                        <SectionErrorBoundary sectionName="تسجيل الحضور">
                            <Attendance user={user} theme={theme} markets={markets} isActive={currentView === 'attendance'} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('branchNumbers') && (
                    <div className={currentView === 'branchNumbers' ? 'block' : 'hidden'} aria-hidden={currentView !== 'branchNumbers'}>
                        <SectionErrorBoundary sectionName="أرقام الفروع">
                            <BranchNumbers user={user} theme={theme} markets={markets} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('employees') && (
                    <div className={currentView === 'employees' ? 'block' : 'hidden'} aria-hidden={currentView !== 'employees'}>
                        <SectionErrorBoundary sectionName="الموظفين">
                            <Employees user={user} theme={theme} />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('updates') && (
                    <div className={currentView === 'updates' ? 'block' : 'hidden'} aria-hidden={currentView !== 'updates'}>
                        <SectionErrorBoundary sectionName="التحديثات">
                            <Updates
                              user={user}
                              hasPendingUpdate={swUpdateBanner === 'available'}
                              onApplyUpdate={handleApplyImmediateReload}
                            />
                        </SectionErrorBoundary>
                    </div>
                )}
                {mountedViews.includes('settings') && (
                    <div className={currentView === 'settings' ? 'block' : 'hidden'} aria-hidden={currentView !== 'settings'}>
                        <SectionErrorBoundary sectionName="الإعدادات">
                            <Settings user={user} settings={settings} markets={markets} theme={theme} setTheme={setTheme as any} />
                        </SectionErrorBoundary>
                    </div>
                )}
            </div>
        </main>
      </div>

      {/* سهم جانبي صغير للرجوع لأعلى الصفحة - يظهر في نسخة الكمبيوتر فقط ولا يظهر على الهاتف نهائياً */}
      {showScrollTop && (
        <button
          onClick={scrollToTop}
          className="hidden md:flex fixed bottom-8 right-6 z-40 items-center justify-center w-11 h-11 rounded-full backdrop-blur-xl bg-slate-900/65 border border-blue-500/40 text-blue-400 hover:text-white shadow-[0_0_20px_rgba(59,130,246,0.35)] hover:shadow-[0_0_25px_rgba(59,130,246,0.6)] hover:border-blue-400 hover:scale-110 active:scale-95 transition-all duration-300 cursor-pointer group"
          title="الطلوع إلى بداية الصفحة"
          aria-label="الطلوع إلى بداية الصفحة"
        >
          <ChevronUp size={20} className="group-hover:-translate-y-0.5 transition-transform" />
        </button>
      )}

      {/* شريط التنقل السفلي في نسخة الهاتف فقط */}
      {visibleBottomNavItems.length > 0 && (
          <nav
            dir="rtl"
            className="md:hidden fixed bottom-0 left-0 right-0 z-[75] backdrop-blur-xl bg-slate-950/95 border-t border-blue-500/40 shadow-[0_-4px_20px_rgba(59,130,246,0.3)] px-0.5 py-1 overflow-x-hidden"
          >
            <div className="flex items-stretch justify-between gap-0.5 w-full overflow-x-hidden">
              {visibleBottomNavItems.map(item => {
                const IconComp = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.onClick}
                    className={`flex-1 min-w-fit flex flex-col items-center justify-center gap-0.5 py-1 px-0.5 rounded-xl transition-colors duration-150 cursor-pointer ${
                      item.isActive
                        ? 'bg-blue-600/85 text-white shadow-[0_0_12px_rgba(59,130,246,0.5)] border border-blue-400/50'
                        : 'text-gray-300 hover:text-white hover:bg-white/5 border border-transparent'
                    }`}
                  >
                    <IconComp size={15} className="shrink-0" />
                    <span className="text-[8.5px] min-[380px]:text-[9.5px] font-black leading-tight whitespace-nowrap text-center tracking-tight">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
      )}

      <footer className="hidden md:block py-2.5 px-4 text-center text-[10px] font-bold text-white/60 backdrop-blur-xl bg-slate-900/65 border-t border-blue-500/40 shadow-[0_0_20px_rgba(59,130,246,0.35)] transition-all duration-300 z-10">
          مع تحيات المطور Amir Lamay
      </footer>

      {/* شات مساعد الإجازات — يظهر في شاشة الحضور والانصراف للموظفين، وفي كل الصفحات للإدارة */}
      {settings.showLeaveAssistant !== false && (user.role === 'admin' || currentView === 'attendance') && (
        <LeaveAssistantChat user={user} />
      )}
    </div>
    )}

    {user && swUpdateBanner && (
      <div
        dir="rtl"
        className="fixed inset-0 z-[10045] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
      >
        <div className="w-full max-w-sm backdrop-blur-xl bg-slate-900/95 border border-cyan-400/50 rounded-3xl p-6 shadow-[0_0_35px_rgba(34,211,238,0.35)] text-center text-white space-y-4 animate-in zoom-in-95">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-600/25 border border-cyan-400/40 flex items-center justify-center text-cyan-300 shadow-[0_0_18px_rgba(34,211,238,0.3)]">
            <RefreshCw size={28} className={swUpdateBanner === 'reloading' ? 'animate-spin' : ''} />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-lg sm:text-xl font-black text-white">
              {swUpdateBanner === 'reloading' ? 'جاري التحديث...' : 'يوجد تحديث'}
            </h3>
            <p className="text-xs sm:text-sm text-blue-200/80 font-bold">
              {swUpdateBanner === 'reloading'
                ? 'جاري تحديث البرنامج وظهور التعديلات الجديدة مباشرة...'
                : 'تتوفر تعديلات جديدة في البرنامج، اضغط للتحديث وظهورها مباشرة.'}
            </p>
          </div>
          {swUpdateBanner === 'available' && (
            <button
              type="button"
              onClick={handleApplyImmediateReload}
              className="w-full min-h-[46px] px-5 py-3 rounded-2xl bg-gradient-to-l from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white font-black text-base shadow-[0_0_20px_rgba(59,130,246,0.5)] transition active:scale-95 cursor-pointer"
            >
              حدث الآن
            </button>
          )}
        </div>
      </div>
    )}

    <GlobalDialogHost />
    </>
  );
};

export default App;
