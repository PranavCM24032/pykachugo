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
    title: '1. Acceptance & Team Registration',
    body: [
      'Team registration details are collected through the official event Google Form and entered into Pykachu Go by event administrators to create team accounts and issue login access.',
      'By ticking the consent checkbox and continuing into Pykachu Go, your team agrees to follow these Terms & Conditions, Oak’s Master Rules, and all instructions issued by the event organizers and admins.',
      'Access to the puzzle terminal, QR scanner, and official scoring requires your explicit acceptance prior to sign-in.',
    ],
  },
  {
    id: 'fair-play',
    title: '2. Tab-Switch Auto-Block & Fair Play',
    body: [
      'Tab Switching Means Auto-Block: Switching browser tabs, minimizing the app, split-screening, or leaving an active puzzle triggers Officer Jenny’s tab-switch monitor. Exceeding the tab-switch limit results in automatic server-side blocking (auto-block) and disqualification from the round.',
      'No Cheating or Key Sharing: Teams must solve Python and C++ challenges independently without sharing security keys, start codes, QR links, or answers with other teams.',
      'Automated scripts, brute-forcing answers, tampering with browser storage, or bypassing QR sector locks is strictly prohibited.',
    ],
  },
  {
    id: 'qr-conduct',
    title: '3. QR Protection & Campus Conduct',
    body: [
      'Do Not Tear or Tamper With QR Codes: Tearing, peeling, removing, hiding, moving, scanning from photos shared by others, or damaging any event QR code is strictly forbidden and results in immediate disqualification.',
      'No Misbehavior Allowed: Respectful conduct is mandatory at all times. Any misbehavior with event volunteers, faculty, organizers, or fellow participants, or causing disruption on campus, will lead to immediate team block and removal from the event.',
    ],
  },
  {
    id: 'device-lock',
    title: '4. Multi-Device Login Not Allowed',
    body: [
      'Each team account is strictly restricted to a single active device (1 team, 1 device). Multi-device login or account sharing across phones/laptops is not allowed and will be blocked automatically.',
      'To switch devices legitimately, sign out while online using the Power LED button so your device lock is released, or request assistance from an Event Admin.',
    ],
  },
  {
    id: 'scoring',
    title: '5. Scoring, Winner Announcement & College Docs',
    body: [
      'All official team scores are calculated on the backend server. Hints apply processing delays/penalties, wrong answers apply a -2% penalty per wrong attempt, repeat solves incur repeat penalties, and exiting an active puzzle applies the exit penalty.',
      'After the event concludes, final winners are announced on the basis of verified gameplay performance, completion, official scores, and rule compliance.',
      'Team registration details, participation logs, and final results are used to document the event for official college records, reports, certificates, and winner recognition.',
    ],
  },
  {
    id: 'admin-authority',
    title: '6. Ultimate & Final Decision of the Admin',
    body: [
      'The ultimate decision regarding rule interpretation, auto-blocks, QR tampering, misconduct, score adjustments, tie-breakers, technical issues, and final winner announcements rests solely with the Event Admin.',
      'Every decision taken by the Admin is final, absolute, and binding—no participant or team may challenge, contest, override, or cross the Admin’s decision.',
    ],
  },
];

const PRIVACY_SECTIONS = [
  {
    id: 'data-collected',
    title: '1. Data Flow & Information We Collect',
    body: [
      'Google Form Registration Data: Participant and team registration details submitted via the official event Google Form are collected by organizers and entered into Pykachu Go by administrators to register teams and enable sign-in.',
      'Account & Gameplay Telemetry: Team Login ID (email), team name, chosen coding language (Python or C++), selected mission sector, puzzle solve records, timestamps, hint usage, wrong attempts, tab-switch counts, server-synced scores, and a generated device ID for single-device session enforcement.',
      'Consent Record: Local browser flags recording that you ticked the consent checkbox along with the acceptance timestamp.',
    ],
  },
  {
    id: 'purpose',
    title: '2. How We Use Your Data',
    body: [
      'Event Execution & Winner Selection: Your registered team data and gameplay telemetry are used to authenticate your team, unlock assigned puzzle tracks, prevent multi-device sharing, compute official scores and penalties, and announce final winners after the event based on verified gameplay.',
      'College Event Documentation: Following the conclusion of the event, submitted team details, participation records, and final event outcomes are used to document the event in official college records, reports, attendance/participation logs, and winner archives.',
      'We do not sell participant data, display third-party ads, or use cross-site advertising trackers.',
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
    title: '4. Data Protection & Retention (DPDP Act, 2023)',
    body: [
      'In line with the Digital Personal Data Protection Act, 2023, we collect only the minimum data needed to operate Pykachu Go, announce event winners, and complete official college documentation.',
      'Start codes and answer digests use SHA-256 verification over HTTPS. Active game telemetry is cleared when administrators reset an event epoch, while registered participation details and final results may be retained for official college event documentation.',
    ],
  },
  {
    id: 'rights',
    title: '5. Participant Rights & Admin Authority',
    body: [
      'You may request review or correction of your team registration details, release of a device session lock, or removal of non-archival records after college documentation concludes by contacting an Event Admin.',
      'All event disputes, eligibility checks, score reviews, and final winner determinations are governed exclusively by the Event Admin. The Admin’s ultimate decision is final and binding and cannot be crossed.',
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
    <div className="w-full h-full max-w-3xl mx-auto flex flex-col bg-[#eceff4] text-black border border-neutral-300 rounded-lg shadow-lg overflow-hidden text-left font-sans">
      {/* Simple Soft-Grey & Black-Ink Header */}
      <div className="shrink-0 px-3 py-2.5 sm:px-5 sm:py-3.5 bg-[#e5e7eb] border-b border-neutral-300 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-sm sm:text-base font-bold text-black tracking-tight leading-snug truncate">
            Pykachu Go — {activeTab === 'terms' ? 'Terms & Conditions' : 'Privacy Policy'}
          </h1>
          <p className="text-[11px] sm:text-xs text-neutral-700 truncate">
            DPDP Act, 2023 &amp; Event Participation Guidelines
          </p>
        </div>
      </div>

      {/* Simple Tabs */}
      <div className="shrink-0 px-3 sm:px-5 py-2 bg-[#e5e7eb]/70 border-b border-neutral-300 flex flex-wrap items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={() => {
            playSound('click');
            setActiveTab('terms');
          }}
          className={`px-2.5 sm:px-3.5 py-1.5 min-h-[36px] rounded text-[11px] sm:text-xs font-semibold border cursor-pointer transition-colors ${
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
          className={`px-2.5 sm:px-3.5 py-1.5 min-h-[36px] rounded text-[11px] sm:text-xs font-semibold border cursor-pointer transition-colors ${
            activeTab === 'privacy'
              ? 'bg-black text-white border-black'
              : 'bg-[#f3f4f6] text-black border-neutral-300 hover:bg-neutral-200'
          }`}
        >
          Privacy Policy
        </button>
      </div>

      {/* Clean Near-White Grey Scrollable Text with Black Ink */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 sm:px-5 sm:py-4 bg-[#eceff4] text-black space-y-4">
        {sections.map((section) => (
          <section key={section.id} className="space-y-1.5 border-b border-neutral-300 pb-3.5 last:border-b-0 last:pb-0">
            <h2 className="text-xs sm:text-sm font-bold text-black">
              {section.title}
            </h2>
            <div className="space-y-1.5 text-[11px] sm:text-xs leading-relaxed text-neutral-900">
              {section.body.map((paragraph, index) => (
                <p key={index}>{paragraph}</p>
              ))}
            </div>
          </section>
        ))}
      </div>

      {/* Simple Footer */}
      <div className="shrink-0 px-3 py-2.5 sm:px-5 bg-[#e5e7eb] border-t border-neutral-300 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] sm:text-xs text-neutral-700">
          Pykachu Go · Effective 2026
        </span>

        <div className="flex items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={() => {
              playSound('click');
              onClose();
            }}
            className="px-3 py-1.5 min-h-[36px] rounded border border-neutral-400 bg-[#f3f4f6] hover:bg-neutral-200 text-black text-xs sm:text-sm font-medium cursor-pointer"
          >
            Back
          </button>

          {onAgreeAndReturn && (
            <button
              type="button"
              onClick={() => {
                playSound('ok');
                onAgreeAndReturn();
              }}
              className="px-3 sm:px-4 py-1.5 min-h-[36px] rounded bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold cursor-pointer"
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
        className="absolute inset-0 z-[170] bg-[#050810]/85 flex items-center justify-center p-2 sm:p-3.5 overscroll-contain"
      >
        <div className="w-full h-full flex items-center justify-center min-h-0">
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
