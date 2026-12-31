import type { KidCreatorTile, KidIdeaChip } from '../lib/uiMode';

interface ArtProps {
  className?: string;
}

export function CatCrownArt({ className }: ArtProps) {
  return (
    <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
      {/* Crown */}
      <path
        d="M24 25 L27 11 L35 19 L40 9 L45 19 L53 11 L56 25 Z"
        fill="#FBBF24"
        stroke="#B45309"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <circle cx="40" cy="18" r="2.6" fill="#E84855" />
      {/* Cat ears */}
      <path d="M18 40 L21 21 L34 31 Z" fill="#FF8C69" stroke="#C2410C" strokeWidth="3" strokeLinejoin="round" />
      <path d="M62 40 L59 21 L46 31 Z" fill="#FF8C69" stroke="#C2410C" strokeWidth="3" strokeLinejoin="round" />
      <path d="M22 36 L24 26 L31 32 Z" fill="#FFD4C4" />
      <path d="M58 36 L56 26 L49 32 Z" fill="#FFD4C4" />
      {/* Cat head */}
      <ellipse cx="40" cy="49" rx="25" ry="21" fill="#FF8C69" stroke="#C2410C" strokeWidth="3" />
      {/* Eyes */}
      <circle cx="31" cy="47" r="3.8" fill="#1F2430" />
      <circle cx="49" cy="47" r="3.8" fill="#1F2430" />
      <circle cx="32.2" cy="45.8" r="1.3" fill="#FFF" />
      <circle cx="50.2" cy="45.8" r="1.3" fill="#FFF" />
      {/* Cheeks */}
      <ellipse cx="23.5" cy="53.5" rx="4" ry="2.4" fill="#FF5A79" opacity="0.5" />
      <ellipse cx="56.5" cy="53.5" rx="4" ry="2.4" fill="#FF5A79" opacity="0.5" />
      {/* Nose & smile */}
      <path d="M37 52 L43 52 L40 55.5 Z" fill="#E84855" />
      <path d="M35 58 Q40 62 45 58" stroke="#1F2430" strokeWidth="2.6" strokeLinecap="round" />
      {/* Whiskers */}
      <path d="M12 49 L21 51 M12 55 L21 54 M68 49 L59 51 M68 55 L59 54" stroke="#9A3412" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function AlanaKeychainArt({ className }: ArtProps) {
  return (
    <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
      {/* Metal ring */}
      <circle cx="15" cy="40" r="9" stroke="#94A3B8" strokeWidth="4" />
      <circle cx="15" cy="40" r="9" stroke="#E2E8F0" strokeWidth="1.5" strokeDasharray="8 6" />
      {/* Pill tag */}
      <rect x="20" y="25" width="54" height="30" rx="15" fill="#FF5A5F" stroke="#B8303C" strokeWidth="3" />
      <circle cx="28" cy="40" r="3.5" fill="#FFFBF4" stroke="#B8303C" strokeWidth="2" />
      {/* Star charm */}
      <path
        d="M62 15 L64.5 20.5 L70.5 21 L66 25 L67.3 31 L62 27.8 L56.7 31 L58 25 L53.5 21 L59.5 20.5 Z"
        fill="#FBBF24"
        stroke="#B45309"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      {/* ALANA letters */}
      <text
        x="48"
        y="44.5"
        textAnchor="middle"
        fill="#FFFFFF"
        fontFamily="Fredoka, system-ui, sans-serif"
        fontWeight="700"
        fontSize="12.5"
        letterSpacing="0.5"
      >
        ALANA
      </text>
    </svg>
  );
}

export function CastleArt({ className }: ArtProps) {
  return (
    <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
      {/* Flags */}
      <path d="M21 15 L21 24 M21 15 L30 18.5 L21 22" fill="#FF5A5F" stroke="#B8303C" strokeWidth="2" strokeLinejoin="round" />
      <path d="M40 7 L40 16 M40 7 L50 10.5 L40 14" fill="#F59E0B" stroke="#B45309" strokeWidth="2" strokeLinejoin="round" />
      <path d="M59 15 L59 24 M59 15 L68 18.5 L59 22" fill="#FF5A5F" stroke="#B8303C" strokeWidth="2" strokeLinejoin="round" />
      {/* Roofs */}
      <path d="M13 33 L21 19 L29 33 Z" fill="#0EA5A4" stroke="#087170" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M31 27 L40 13 L49 27 Z" fill="#EC4899" stroke="#9D174D" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M51 33 L59 19 L67 33 Z" fill="#0EA5A4" stroke="#087170" strokeWidth="2.6" strokeLinejoin="round" />
      {/* Towers & wall */}
      <rect x="14" y="33" width="14" height="36" rx="2" fill="#FDE68A" stroke="#B45309" strokeWidth="2.6" />
      <rect x="52" y="33" width="14" height="36" rx="2" fill="#FDE68A" stroke="#B45309" strokeWidth="2.6" />
      <rect x="28" y="27" width="24" height="42" rx="2" fill="#FEF3C7" stroke="#B45309" strokeWidth="2.6" />
      {/* Gate */}
      <path d="M33 69 V53 A7 7 0 0 1 47 53 V69 Z" fill="#8B5CF6" stroke="#5B21B6" strokeWidth="2.6" />
      {/* Windows */}
      <circle cx="21" cy="45" r="3" fill="#0EA5A4" />
      <circle cx="59" cy="45" r="3" fill="#0EA5A4" />
      <circle cx="40" cy="38" r="3.2" fill="#EC4899" />
    </svg>
  );
}

export function UnicornArt({ className }: ArtProps) {
  return (
    <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
      {/* Golden Horn */}
      <path d="M41 24 L52 8 L50 27 Z" fill="#FBBF24" stroke="#B45309" strokeWidth="2.6" strokeLinejoin="round" />
      {/* Rainbow Mane */}
      <path d="M22 30 C13 33 13 47 21 53 C16 58 20 67 29 66" fill="#EC4899" stroke="#BE185D" strokeWidth="2.8" strokeLinecap="round" />
      <path d="M27 24 C19 25 18 35 24 41" fill="#38BDF8" stroke="#0369A1" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M31 20 C25 18 22 24 27 29" fill="#A855F7" stroke="#6B21A8" strokeWidth="2.6" strokeLinecap="round" />
      {/* Ear */}
      <path d="M32 25 L34 15 L41 23 Z" fill="#FFF" stroke="#94A3B8" strokeWidth="2.6" strokeLinejoin="round" />
      {/* Neck & Head */}
      <path
        d="M27 68 L29 44 C29 31 37 24 48 25 L62 32 C67 35 67 44 61 47 L49 49 L48 68 Z"
        fill="#FFFFFF"
        stroke="#64748B"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      {/* Snout blush */}
      <path d="M55 34 C61 35 65 40 61 46 L53 47 Z" fill="#FBCFE8" />
      {/* Eye & Smile */}
      <circle cx="44" cy="37" r="3.4" fill="#1F2430" />
      <circle cx="45" cy="36" r="1.2" fill="#FFF" />
      <circle cx="57" cy="40" r="1.8" fill="#BE185D" />
      <path d="M52 44 Q56 46.5 60 44" stroke="#BE185D" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function IdeaChipArt({ id, className }: { id: KidIdeaChip['id']; className?: string }) {
  switch (id) {
    case 'cat-crown': return <CatCrownArt className={className} />;
    case 'alana-keychain': return <AlanaKeychainArt className={className} />;
    case 'castle': return <CastleArt className={className} />;
    case 'unicorn': return <UnicornArt className={className} />;
  }
}

export function DoodleArt({ className }: ArtProps) {
  return (
    <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
      {/* Paper pad */}
      <rect x="12" y="14" width="46" height="54" rx="10" fill="#FFFDF8" stroke="#D4C4A8" strokeWidth="3" />
      {/* Drawn swirl & star */}
      <path d="M22 54 C24 44 36 44 38 52 C40 58 49 56 50 48" stroke="#0EA5A4" strokeWidth="3.5" strokeLinecap="round" />
      <path
        d="M34 24 L36.8 30.2 L43.5 31 L38.5 35.6 L39.8 42.2 L34 38.8 L28.2 42.2 L29.5 35.6 L24.5 31 L31.2 30.2 Z"
        fill="#FBBF24"
        stroke="#B45309"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      {/* Crayon */}
      <g transform="rotate(30 58 42)">
        <rect x="52" y="18" width="12" height="36" rx="3" fill="#FF5A5F" stroke="#B8303C" strokeWidth="2.6" />
        <path d="M52 54 L58 66 L64 54 Z" fill="#FDE68A" stroke="#B8303C" strokeWidth="2.6" strokeLinejoin="round" />
        <path d="M55.5 61 L58 66 L60.5 61 Z" fill="#FF5A5F" />
      </g>
    </svg>
  );
}

export function BlocksArt({ className }: ArtProps) {
  return (
    <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
      {/* Bottom left teal cube */}
      <path d="M12 46 L26 39 L40 46 L26 53 Z" fill="#2DD4BF" stroke="#0F766E" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M12 46 L26 53 L26 68 L12 61 Z" fill="#0EA5A4" stroke="#0F766E" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M40 46 L26 53 L26 68 L40 61 Z" fill="#0D9488" stroke="#0F766E" strokeWidth="2.4" strokeLinejoin="round" />
      {/* Bottom right amber cube */}
      <path d="M40 46 L54 39 L68 46 L54 53 Z" fill="#FCD34D" stroke="#B45309" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M40 46 L54 53 L54 68 L40 61 Z" fill="#F59E0B" stroke="#B45309" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M68 46 L54 53 L54 68 L68 61 Z" fill="#D97706" stroke="#B45309" strokeWidth="2.4" strokeLinejoin="round" />
      {/* Top center coral cube */}
      <path d="M26 24 L40 17 L54 24 L40 31 Z" fill="#FF8589" stroke="#B8303C" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M26 24 L40 31 L40 46 L26 39 Z" fill="#FF5A5F" stroke="#B8303C" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M54 24 L40 31 L40 46 L54 39 Z" fill="#E11D48" stroke="#B8303C" strokeWidth="2.4" strokeLinejoin="round" />
    </svg>
  );
}

export function ToysArt({ className }: ArtProps) {
  return (
    <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
      {/* Rocket */}
      <path d="M40 10 C52 20 54 36 52 52 L28 52 C26 36 28 20 40 10 Z" fill="#FFFFFF" stroke="#475569" strokeWidth="3" strokeLinejoin="round" />
      <path d="M32 22 C36 16 40 10 40 10 C40 10 44 16 48 22 Z" fill="#FF5A5F" stroke="#B8303C" strokeWidth="2.4" strokeLinejoin="round" />
      {/* Fins */}
      <path d="M28 40 L16 54 L28 52 Z" fill="#EC4899" stroke="#9D174D" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M52 40 L64 54 L52 52 Z" fill="#EC4899" stroke="#9D174D" strokeWidth="2.6" strokeLinejoin="round" />
      {/* Window */}
      <circle cx="40" cy="34" r="7.5" fill="#38BDF8" stroke="#0369A1" strokeWidth="2.6" />
      <circle cx="42" cy="32" r="2.2" fill="#E0F2FE" />
      {/* Flame */}
      <path d="M33 54 C33 63 40 70 40 70 C40 70 47 63 47 54 Z" fill="#FBBF24" stroke="#D97706" strokeWidth="2.4" strokeLinejoin="round" />
    </svg>
  );
}

export function LibraryArt({ className }: ArtProps) {
  return (
    <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
      {/* Toy box / chest */}
      <rect x="14" y="34" width="52" height="34" rx="10" fill="#60A5FA" stroke="#1D4ED8" strokeWidth="3" />
      <path d="M12 36 C12 28 18 24 26 24 H54 C62 24 68 28 68 36 Z" fill="#93C5FD" stroke="#1D4ED8" strokeWidth="3" />
      {/* Star popping out */}
      <path
        d="M32 10 L34.5 15.5 L40.5 16 L36 20 L37.3 25.5 L32 22.5 L26.7 25.5 L28 20 L23.5 16 L29.5 15.5 Z"
        fill="#FBBF24"
        stroke="#B45309"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      {/* Heart popping out */}
      <path
        d="M52 24 C52 24 44 19 44 14.5 C44 12 46 10.5 48.2 10.5 C49.8 10.5 51.2 11.4 52 12.8 C52.8 11.4 54.2 10.5 55.8 10.5 C58 10.5 60 12 60 14.5 C60 19 52 24 52 24 Z"
        fill="#FF5A5F"
        stroke="#B8303C"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      {/* Clasp */}
      <rect x="34" y="42" width="12" height="10" rx="4" fill="#FDE68A" stroke="#B45309" strokeWidth="2.4" />
    </svg>
  );
}

export function CreatorTileArt({ id, className }: { id: KidCreatorTile['id']; className?: string }) {
  switch (id) {
    case 'doodle': return <DoodleArt className={className} />;
    case 'voxel': return <BlocksArt className={className} />;
    case 'nameplate': return <AlanaKeychainArt className={className} />;
    case 'toys': return <ToysArt className={className} />;
    case 'library': return <LibraryArt className={className} />;
  }
}

export function MiniShapeIcon({ shape }: { shape: 'pill' | 'cloud' | 'heart' | 'star' | 'crown' | 'tag' | 'none' }) {
  switch (shape) {
    case 'pill':
      return (
        <svg viewBox="0 0 36 28" className="kid-mini-svg" aria-hidden="true" fill="none">
          <rect x="3" y="6" width="30" height="16" rx="8" fill="#FF5A5F" stroke="#B8303C" strokeWidth="2.4" />
        </svg>
      );
    case 'cloud':
      return (
        <svg viewBox="0 0 36 28" className="kid-mini-svg" aria-hidden="true" fill="none">
          <path d="M10 22 H26 A6 6 0 0 0 27 10.3 A7 7 0 0 0 13.5 9 A5.5 5.5 0 0 0 10 22 Z" fill="#38BDF8" stroke="#0369A1" strokeWidth="2.2" strokeLinejoin="round" />
        </svg>
      );
    case 'heart':
      return (
        <svg viewBox="0 0 36 28" className="kid-mini-svg" aria-hidden="true" fill="none">
          <path d="M18 24 C18 24 6 16.5 6 10 C6 6.5 8.8 4 12 4 C14.5 4 16.7 5.4 18 7.5 C19.3 5.4 21.5 4 24 4 C27.2 4 30 6.5 30 10 C30 16.5 18 24 18 24 Z" fill="#EC4899" stroke="#9D174D" strokeWidth="2.2" strokeLinejoin="round" />
        </svg>
      );
    case 'star':
      return (
        <svg viewBox="0 0 36 28" className="kid-mini-svg" aria-hidden="true" fill="none">
          <path d="M18 2.5 L21.5 10 L29.5 11 L23.5 16.5 L25 24.5 L18 20.5 L11 24.5 L12.5 16.5 L6.5 11 L14.5 10 Z" fill="#FBBF24" stroke="#B45309" strokeWidth="2.2" strokeLinejoin="round" />
        </svg>
      );
    case 'crown':
      return (
        <svg viewBox="0 0 36 28" className="kid-mini-svg" aria-hidden="true" fill="none">
          <path d="M5 22 L7 8 L14 15 L18 6 L22 15 L29 8 L31 22 Z" fill="#F59E0B" stroke="#B45309" strokeWidth="2.2" strokeLinejoin="round" />
        </svg>
      );
    case 'tag':
      return (
        <svg viewBox="0 0 36 28" className="kid-mini-svg" aria-hidden="true" fill="none">
          <path d="M4 14 L11 6 H31 V22 H11 Z" fill="#0EA5A4" stroke="#087170" strokeWidth="2.2" strokeLinejoin="round" />
          <circle cx="11" cy="14" r="2.2" fill="#FFF" />
        </svg>
      );
    case 'none':
      return (
        <svg viewBox="0 0 36 28" className="kid-mini-svg" aria-hidden="true" fill="none">
          <circle cx="18" cy="14" r="9" stroke="#64748B" strokeWidth="2.4" />
          <path d="M12 20 L24 8" stroke="#64748B" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      );
  }
}

export function KidToyArt({ id, className }: { id: 'kitty' | 'rocket' | 'heart-dish' | 'fidget' | 'pencil-cup' | 'crown'; className?: string }) {
  switch (id) {
    case 'kitty':
      return <CatCrownArt className={className} />;
    case 'rocket':
      return <ToysArt className={className} />;
    case 'heart-dish':
      return (
        <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
          <path d="M40 66 C40 66 13 49 13 31 C13 21 20.5 14 29 14 C34.5 14 38.2 17 40 21 C41.8 17 45.5 14 51 14 C59.5 14 67 21 67 31 C67 49 40 66 40 66 Z" fill="#EC4899" stroke="#9D174D" strokeWidth="3" strokeLinejoin="round" />
          <path d="M40 57 C40 57 21 44 21 31.5 C21 25.5 25.5 21.5 30.5 21.5 C35 21.5 38 24 40 27.5 C42 24 45 21.5 49.5 21.5 C54.5 21.5 59 25.5 59 31.5 C59 44 40 57 40 57 Z" fill="#FBCFE8" />
        </svg>
      );
    case 'fidget':
      return (
        <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
          <circle cx="40" cy="21" r="11" fill="#0EA5A4" stroke="#087170" strokeWidth="3" />
          <circle cx="23" cy="52" r="11" fill="#F59E0B" stroke="#B45309" strokeWidth="3" />
          <circle cx="57" cy="52" r="11" fill="#FF5A5F" stroke="#B8303C" strokeWidth="3" />
          <path d="M40 28 L28 47 L52 47 Z" fill="#E2E8F0" stroke="#475569" strokeWidth="3" strokeLinejoin="round" />
          <circle cx="40" cy="41" r="9" fill="#FFF" stroke="#475569" strokeWidth="3" />
          <circle cx="40" cy="41" r="4" fill="#8B5CF6" />
        </svg>
      );
    case 'pencil-cup':
      return (
        <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
          {/* Pencils sticking out */}
          <rect x="25" y="12" width="7" height="24" rx="2" fill="#FBBF24" stroke="#B45309" strokeWidth="2.4" transform="rotate(-12 28 24)" />
          <rect x="46" y="10" width="7" height="26" rx="2" fill="#FF5A5F" stroke="#B8303C" strokeWidth="2.4" transform="rotate(10 49 24)" />
          {/* Twisted cup */}
          <path d="M20 30 H60 L54 68 H26 Z" fill="#0EA5A4" stroke="#087170" strokeWidth="3" strokeLinejoin="round" />
          <path d="M24 30 L34 68 M36 30 L45 68 M48 30 L53 68" stroke="#5EEAD4" strokeWidth="2.6" strokeLinecap="round" />
        </svg>
      );
    case 'crown':
      return (
        <svg viewBox="0 0 80 80" className={className} aria-hidden="true" fill="none">
          <path d="M12 60 L16 24 L30 40 L40 16 L50 40 L64 24 L68 60 Z" fill="#FBBF24" stroke="#B45309" strokeWidth="3.2" strokeLinejoin="round" />
          <rect x="12" y="54" width="56" height="10" rx="4" fill="#F59E0B" stroke="#B45309" strokeWidth="3" />
          <circle cx="40" cy="45" r="4.5" fill="#FF5A5F" />
          <circle cx="24" cy="48" r="3.5" fill="#0EA5A4" />
          <circle cx="56" cy="48" r="3.5" fill="#EC4899" />
        </svg>
      );
  }
}
