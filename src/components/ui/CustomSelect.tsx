import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppIcon } from './AppIcon';
import { playSound } from '../../services/audio';
import type { MissionGroup, SelectOption } from '../../types/game';

interface CustomSelectProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options?: SelectOption[];
  groups?: MissionGroup[];
  placeholder?: string;
  playClick?: boolean;
  accent?: 'blue' | 'amber' | 'white';
  size?: 'default' | 'compact';
}

export const CustomSelect: React.FC<CustomSelectProps> = ({
  id,
  value,
  onChange,
  options = [],
  groups = [],
  placeholder = 'Select...',
  playClick = true,
  accent = 'blue',
  size = 'default',
}) => {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({
    position: 'fixed',
    visibility: 'hidden',
    zIndex: 99999,
  });
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const flatOptions = useMemo(() => {
    const list: SelectOption[] = [...options];
    groups.forEach((g) => {
      g.missions.forEach((m) => list.push(m));
    });
    return list;
  }, [options, groups]);

  const selectedOption = useMemo(
    () => flatOptions.find((o) => o.value === value) || flatOptions[0] || null,
    [flatOptions, value]
  );
  const accentStyles = accent === 'amber'
    ? 'hover:border-amber-500/50 focus:border-amber-500'
    : accent === 'white'
      ? 'hover:border-white/70 focus:border-white'
      : 'hover:border-blue-500/50 focus:border-blue-500';
  const optionHover = accent === 'amber'
    ? 'hover:bg-amber-500/10'
    : accent === 'white'
      ? 'hover:bg-white/10'
      : 'hover:bg-blue-500/10';
  const optionSelected = accent === 'amber'
    ? 'bg-amber-500/15 text-white font-semibold'
    : accent === 'white'
      ? 'bg-white/15 text-white font-semibold'
      : 'bg-blue-500/15 text-white font-semibold';

  const updatePosition = React.useCallback(() => {
    const btn = btnRef.current;
    const menu = menuRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const screenEl = btn.closest('#screen') as HTMLElement | null;
    if (screenEl) {
      const sRect = screenEl.getBoundingClientRect();
      if (rect.bottom < sRect.top || rect.top > sRect.bottom) {
        setOpen(false);
        return;
      }

      const innerPad = 6;
      const availW = Math.max(120, sRect.width - innerPad * 2);
      const desiredMinWidth = groups.length > 0 ? Math.min(220, availW) : rect.width;
      const menuWidth = Math.min(availW, Math.max(rect.width, desiredMinWidth));
      const relLeft = rect.left - sRect.left;
      const clampedLeft = Math.max(
        innerPad,
        Math.min(relLeft, sRect.width - menuWidth - innerPad)
      );

      const targetMaxH = window.innerWidth < 640 ? 280 : 280;
      const maxAllowed = Math.max(100, Math.min(targetMaxH, sRect.height - innerPad * 2));
      const menuRaw = menu ? menu.scrollHeight || maxAllowed : maxAllowed;
      const needed = Math.min(menuRaw, maxAllowed);
      const availBelow = Math.max(0, sRect.bottom - rect.bottom - innerPad);
      const availAbove = Math.max(0, rect.top - sRect.top - innerPad);

      const openUp = availBelow < needed && availAbove > availBelow;
      const cap = openUp
        ? Math.max(88, Math.min(maxAllowed, availAbove))
        : Math.max(88, Math.min(maxAllowed, availBelow));

      setMenuStyle({
        position: 'absolute',
        visibility: 'visible',
        width: `${menuWidth}px`,
        left: `${clampedLeft}px`,
        zIndex: 135,
        maxHeight: `${cap}px`,
        ...(openUp
          ? { top: 'auto', bottom: `${sRect.bottom - rect.top + 6}px` }
          : { top: `${rect.bottom - sRect.top + 6}px`, bottom: 'auto' }),
      });
      return;
    }

    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      setOpen(false);
      return;
    }

    const desiredMinWidth = groups.length > 0 ? 220 : rect.width;
    const menuWidth = Math.min(window.innerWidth - 16, Math.max(rect.width, desiredMinWidth));
    const clampedLeft = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));

    const targetMaxH = window.innerWidth < 640 ? 304 : 280;
    const maxAllowed = Math.max(120, Math.min(targetMaxH, window.innerHeight - 16));
    const menuRaw = menu ? menu.scrollHeight || maxAllowed : maxAllowed;
    const needed = Math.min(menuRaw, maxAllowed);
    const availBelow = Math.max(0, window.innerHeight - rect.bottom - 10);
    const availAbove = Math.max(0, rect.top - 10);

    const openUp = availBelow < needed && availAbove > availBelow;
    const cap = openUp
      ? Math.max(96, Math.min(maxAllowed, availAbove))
      : Math.max(96, Math.min(maxAllowed, availBelow));

    setMenuStyle({
      position: 'fixed',
      visibility: 'visible',
      width: `${menuWidth}px`,
      left: `${clampedLeft}px`,
      zIndex: 99999,
      maxHeight: `${cap}px`,
      ...(openUp
        ? { top: 'auto', bottom: `${window.innerHeight - rect.top + 6}px` }
        : { top: `${rect.bottom + 6}px`, bottom: 'auto' }),
    });
  }, [groups.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    return () => cancelAnimationFrame(raf);
  }, [open, options.length, groups.length, updatePosition]);

  useEffect(() => {
    if (!open) return;

    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        wrapRef.current &&
        !wrapRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };

    const onScroll = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target && menuRef.current && (target === menuRef.current || menuRef.current.contains(target))) {
        return;
      }
      updatePosition();
    };

    const onResize = () => updatePosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };

    document.addEventListener('click', onDocClick, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('click', onDocClick, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, updatePosition]);

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (playClick) playSound('toggle', 0.22);
    setOpen((prev) => !prev);
  };

  const handleSelect = (optValue: string) => {
    if (playClick) playSound('ok', 0.25);
    onChange(optValue);
    setOpen(false);
  };

  const renderIcon = (icon?: string) => {
    if (!icon) return null;
    const src =
      icon.startsWith('http://') ||
      icon.startsWith('https://') ||
      icon.startsWith('data:') ||
      icon.startsWith('/')
        ? icon
        : `/${icon}`;
    return (
      <img
        src={src}
        alt=""
        onError={(e) => {
          e.currentTarget.style.display = 'none';
        }}
        className="w-4 h-4 sm:w-5 sm:h-5 shrink-0 object-contain inline-block pointer-events-none select-none"
      />
    );
  };

  const getGroupLabelClass = (group: MissionGroup) => {
    const labelUpper = (group.label || '').toUpperCase();
    if (labelUpper.includes('LEVEL 2')) return 'text-yellow-500';
    if (labelUpper.includes('LEVEL 3')) return 'text-red-500';
    return 'text-blue-400';
  };

  return (
    <div ref={wrapRef} className="relative w-full custom-select custom-select-host" id={`${id}Wrapper`}>
      <button
        ref={btnRef}
        id={id}
        type="button"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={handleToggle}
        className={`w-full ${size === 'compact' ? 'h-10' : 'h-12'} bg-[#070b14] border border-slate-800 rounded-lg pl-2.5 pr-2 sm:pl-3 sm:pr-3 text-white text-left flex items-center justify-between gap-2 ${accentStyles} focus:outline-none transition-all cursor-pointer text-[11px] sm:text-xs`}
      >
        <span className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          {renderIcon(selectedOption?.icon)}
          <span className="truncate">{selectedOption ? selectedOption.label : placeholder}</span>
        </span>
        <AppIcon name={open ? 'expand_less' : 'expand_more'} className="pointer-events-none shrink-0 text-base text-gray-500 sm:text-lg" />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={menuStyle}
            className="z-50 w-full overflow-y-auto bg-[#0a0f1d] border border-slate-800 rounded-lg shadow-2xl custom-select-menu py-1"
          >
            {options.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={opt.value === value}
                onClick={(e) => {
                  e.stopPropagation();
                  handleSelect(opt.value);
                }}
                className={`w-full min-h-[42px] sm:min-h-[38px] text-left px-2.5 sm:px-3 py-1.5 ${
                  opt.value === value ? optionSelected : 'text-gray-300'
                } ${optionHover} hover:text-white flex items-center gap-1.5 sm:gap-2 transition-colors cursor-pointer text-xs`}
              >
                {renderIcon(opt.icon)}
                <span className="truncate">{opt.label}</span>
              </button>
            ))}

            {groups.map((group) => (
              <React.Fragment key={group.level}>
                <div
                  className={`px-2.5 sm:px-3 pt-2 pb-1 text-[9px] sm:text-[10px] uppercase tracking-widest font-bold pointer-events-none select-none ${getGroupLabelClass(group)}`}
                >
                  {(group.label || '').replace(/:\s*$/, '')}
                </div>
                {group.missions.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={opt.value === value}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSelect(opt.value);
                    }}
                    className={`w-full min-h-[42px] sm:min-h-[38px] text-left px-2.5 sm:px-3 py-1.5 ${
                      opt.value === value ? optionSelected : 'text-gray-300'
                    } ${optionHover} hover:text-white flex items-center gap-1.5 sm:gap-2 transition-colors cursor-pointer text-xs`}
                  >
                    {renderIcon(opt.icon)}
                    <span className="truncate">{opt.label}</span>
                  </button>
                ))}
              </React.Fragment>
            ))}
          </div>,
          (btnRef.current?.closest('#screen') as HTMLElement | null) || document.body
        )}
    </div>
  );
};
