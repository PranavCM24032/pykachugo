import React, { useEffect, useState } from 'react';
import { playSound } from '../../services/audio';

export type LegalDocTab = 'terms' | 'privacy';

interface LegalDocsPageProps {
  initialTab?: LegalDocTab;
  mode?: 'page' | 'modal';
  onClose: () => void;
  onAgreeAndReturn?: () => void;
}

const TERMS_SECTIONS = [
  {
    id: 'acceptance',
    title: '1. Acceptance of Terms',
    body: [
      'By checking "I agree" and continuing into Pykachu Go, your team agrees to follow these Terms & Conditions, Oak’s Master Rules, and all event rules set by the organizers.',
      'Access to the puzzle terminal, QR scanner, and leaderboard scoring requires your explicit agreement before sign-in.',
    ],
  },
  {
    id: 'fair-play',
    title: '2. Fair Play & Anti-Cheat Rules',
    body: [
      'Teams must solve Python and C++ challenges independently without sharing security keys, start codes, QR links, or answers with other teams.',
      'Switching tabs, minimizing the browser, or leaving an active puzzle screen triggers Officer Jenny’s tab-switch monitor. Exceeding the allowed tab-switch limit results in an automatic penalty or server-side team block.',
      'Automated scripts, brute-forcing answers, tampering with local storage, or bypassing QR sector locks is strictly prohibited.',
    ],
  },
  {
    id: 'scoring',
    title: '3. Scoring, Hints & Penalties',
    body: [
      'All official team scores are calculated and stored on the backend server. Local browser caches only preserve progress during brief network drops.',
      'Using hints applies the configured cooldown and time/score penalty. Wrong attempts apply a -5% penalty per wrong submission, repeat solves incur repeat penalties, and exiting an active puzzle applies the exit penalty.',
    ],
  },
  {
    id: 'device-lock',
    title: '4. Single-Device Session Lock',
    body: [
      'Each team account is locked to one active device per session. Logging in on another device without signing out will be blocked.',
      'To switch devices, sign out while online using the Power LED button so your device lock is released, or ask an event administrator for help.',
    ],
  },
  {
    id: 'availability',
    title: '5. Offline Sync & Organizer Decisions',
    body: [
      'If your internet connection drops, submissions are queued locally and synced automatically once you are back online. Please wait for sync completion before signing out.',
      'Event organizers reserve the right to inspect activity logs, adjust scores for rule violations, and make final leaderboard decisions.',
    ],
  },
];

const PRIVACY_SECTIONS = [
  {
    id: 'data-collected',
    title: '1. Information We Collect',
    body: [
      'Account Details: Team Login ID (email), team name, chosen coding language (Python or C++), and selected mission sector.',
      'Gameplay Telemetry: Puzzle solve records, timestamps, hint usage, wrong attempts, tab-switch counts, server-synced scores, and a generated device ID for single-device session enforcement.',
      'Consent Record: Local storage flags recording that you checked "I agree" along with the acceptance timestamp.',
    ],
  },
  {
    id: 'purpose',
    title: '2. How We Use Your Data',
    body: [
      'Your data is used strictly to authenticate your team, unlock assigned puzzle tracks, prevent multi-device sharing, compute official scores and penalties, and restore progress after refreshes or network drops.',
      'We do not sell participant data, show third-party ads, or use cross-site advertising trackers.',
    ],
  },
  {
    id: 'camera-storage',
    title: '3. Camera Access & Browser Storage',
    body: [
      'Camera Permission: Used only on the QR Scanner screen to decode QR codes locally in your browser. No photos or video are ever recorded or uploaded.',
      'IndexedDB & LocalStorage: Used to cache public puzzle metadata, queue offline submissions, save audio preferences, and remember your session state.',
    ],
  },
  {
    id: 'dpdp',
    title: '4. Data Protection (DPDP Act, 2023)',
    body: [
      'In line with the Digital Personal Data Protection Act, 2023, we collect only the minimum data needed to operate Pykachu Go.',
      'Start codes and answer digests use SHA-256 verification over HTTPS. Event telemetry is retained only for the active event epoch and cleared when administrators reset the event.',
    ],
  },
  {
    id: 'rights',
    title: '5. Participant Rights & Contact',
    body: [
      'You may request review or correction of your team details, release of a device session lock, or removal of team records after the event concludes by contacting the event administrators.',
    ],
  },
];

export const LegalDocsPage: React.FC<LegalDocsPageProps> = ({
  initialTab = 'terms',
  mode = 'page',
  onClose,
  onAgreeAndReturn,
}) => {
  const [activeTab, setActiveTab] = useState<LegalDocTab>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const sections = activeTab === 'terms' ? TERMS_SECTIONS : PRIVACY_SECTIONS;

  const documentCard = (
    <div className="w-full max-w-3xl mx-auto flex flex-col max-h-full bg-[#eceff4] text-black border border-neutral-300 rounded-lg shadow-lg overflow-hidden text-left font-sans">
      {/* Simple Soft-Grey & Black-Ink Header */}
      <div className="shrink-0 px-4 py-3 sm:px-6 sm:py-4 bg-[#e5e7eb] border-b border-neutral-300 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-base sm:text-lg font-bold text-black tracking-tight">
            Pykachu Go — {activeTab === 'terms' ? 'Terms & Conditions' : 'Privacy Policy'}
          </h1>
          <p className="text-xs text-neutral-700">
            DPDP Act, 2023 &amp; Event Participation Guidelines
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            playSound('click');
            onClose();
          }}
          className="px-3 py-1.5 rounded border border-neutral-400 bg-[#f3f4f6] hover:bg-neutral-200 text-black text-xs sm:text-sm font-medium cursor-pointer shrink-0"
        >
          {mode === 'page' ? 'Back to Game' : 'Close'}
        </button>
      </div>

      {/* Simple Tabs */}
      <div className="shrink-0 px-4 sm:px-6 py-2.5 bg-[#e5e7eb]/70 border-b border-neutral-300 flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            playSound('click');
            setActiveTab('terms');
          }}
          className={`px-3.5 py-1.5 rounded text-xs sm:text-sm font-semibold border cursor-pointer transition-colors ${
            activeTab === 'terms'
              ? 'bg-black text-white border-black'
              : 'bg-[#f3f4f6] text-black border-neutral-300 hover:bg-neutral-200'
          }`}
        >
          Terms &amp; Conditions
        </button>
        <button
          type="button"
          onClick={() => {
            playSound('click');
            setActiveTab('privacy');
          }}
          className={`px-3.5 py-1.5 rounded text-xs sm:text-sm font-semibold border cursor-pointer transition-colors ${
            activeTab === 'privacy'
              ? 'bg-black text-white border-black'
              : 'bg-[#f3f4f6] text-black border-neutral-300 hover:bg-neutral-200'
          }`}
        >
          Privacy Policy
        </button>
      </div>

      {/* Clean Near-White Grey Scrollable Text with Black Ink */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 bg-[#eceff4] text-black space-y-5">
        {sections.map((section) => (
          <section key={section.id} className="space-y-1.5 border-b border-neutral-300 pb-4 last:border-b-0 last:pb-0">
            <h2 className="text-sm sm:text-base font-bold text-black">
              {section.title}
            </h2>
            <div className="space-y-1.5 text-xs sm:text-sm leading-relaxed text-neutral-900">
              {section.body.map((paragraph, index) => (
                <p key={index}>{paragraph}</p>
              ))}
            </div>
          </section>
        ))}
      </div>

      {/* Simple Footer */}
      <div className="shrink-0 px-4 py-3 sm:px-6 bg-[#e5e7eb] border-t border-neutral-300 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-neutral-700">
          Pykachu Go · Effective 2026
        </span>

        <div className="flex items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={() => {
              playSound('click');
              onClose();
            }}
            className="px-3.5 py-1.5 rounded border border-neutral-400 bg-[#f3f4f6] hover:bg-neutral-200 text-black text-xs sm:text-sm font-medium cursor-pointer"
          >
            {mode === 'page' ? 'Return to App' : 'Back'}
          </button>

          {onAgreeAndReturn && (
            <button
              type="button"
              onClick={() => {
                playSound('ok');
                onAgreeAndReturn();
              }}
              className="px-4 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold cursor-pointer"
            >
              I Agree &amp; Return
            </button>
          )}
        </div>
      </div>
    </div>
  );

  if (mode === 'modal') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={activeTab === 'terms' ? 'Terms and Conditions' : 'Privacy Policy'}
        className="fixed inset-0 z-[140] bg-black/60 flex items-center justify-center p-2.5 sm:p-6"
      >
        <div className="w-full h-full max-h-[90dvh] flex items-center justify-center">
          {documentCard}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh w-full bg-[#e5e7eb] text-black flex flex-col justify-center p-3 sm:p-8">
      <div className="w-full max-h-[92dvh] flex flex-col">{documentCard}</div>
    </div>
  );
};
