export type IllustrationName = "book-open" | "calendar" | "check-circle" | "mail-open" | "inbox" | "graduation-cap" | "info" | "search";

function Subject({ name }: { name: IllustrationName }) {
  switch (name) {
    case "book-open":
    case "graduation-cap":
      return <>
        <path fill="#8275D9" d="M174 80H63a10 10 0 0 0 0 20h111v-4H67a6 6 0 0 1 0-12h107Z" />
        <path fill="white" d="M172 84H67a6 6 0 0 0 0 12h105q-4-6 0-12Z" />
        <path fill="#B1A8ED" d="M68 60h103a10 10 0 0 1 0 20H68v-4h99a6 6 0 0 0 0-12H68Z" />
        <path fill="#F3F1FF" d="M70 64h97a6 6 0 0 1 0 12H70q4-6 0-12Z" />
        {name === "book-open" ? <>
          <path fill="#8275D9" d="M55 54h126v3q0 3-3 3H58q-3 0-3-3Z" />
          <path fill="#D2CBFF" d="M59 46q30-7 59 4 29-11 59-4v9H59Z" />
          <path stroke="#A198E3" strokeWidth="1.6" d="M65 50q22-4 37 1m53-2 16 1" />
          <path fill="#F3F1FF" d="M118 53Q96 38 59 46l15-25q25-6 44 6 19-12 44-6l15 25q-37-8-59 7Z" />
          <path d="M118 27v26" />
          <path stroke="#A198E3" d="M80 28q14-3 27 2M76 36q11-3 22 0m31-6q13-5 27-2m-27 10q9-4 19-3" />
          <path fill="#FFC09B" stroke="#BE694A" d="M138 45v24l6-5 6 5V43q-6 0-12 2Z" />
        </> : <>
          <path fill="#B1A8ED" d="M80 34v18q34 16 68 0V34Z" />
          <path fill="#D2CBFF" d="m51 30 63-19 63 19-63 19Z" />
          <path d="m114 30 47 6v17" />
          <path fill="#FFC09B" d="m161 47-4 10h8Z" />
        </>}
      </>;
    case "calendar":
      return <>
        <path fill="#B1A8ED" d="m94 27 65 1 23 71H80Z" />
        <g transform="translate(12 0) skewX(-10)">
          <rect x="62" y="25" width="110" height="74" rx="8" fill="#F3F1FF" />
          <path fill="#B1A8ED" d="M62 46V33q0-8 8-8h94q8 0 8 8v13Z" />
          <path d="M86 17v16m31-16v16m31-16v16" strokeWidth="5" />
          <path d="M81 62h6m14 0h6m14 0h6m14 0h6M81 81h6m14 0h6m14 0h6" stroke="#A198E3" strokeWidth="6" />
          <circle cx="144" cy="81" r="7" fill="#FFC09B" stroke="#BE694A" />
        </g>
      </>;
    case "mail-open":
    case "inbox":
      return <>
        <path fill="#B1A8ED" d="M60 48 115 13l55 35v44q0 8-8 8H68q-8 0-8-8Z" />
        <rect x="77" y="24" width="76" height="62" rx="5" fill="#F3F1FF" />
        <path d="M91 39h48M91 49h32" stroke="#A198E3" />
        <path fill="#D2CBFF" d="m60 48 55 34 55-34v44q0 8-8 8H68q-8 0-8-8Z" />
        <path fill="#B1A8ED" d="m63 98 46-29q6-4 12 0l46 29q-2 2-6 2H69q-4 0-6-2Z" />
      </>;
    default:
      return <>
        <g transform="translate(9 0) skewX(-9)">
          <rect x="72" y="20" width="80" height="80" rx="8" fill="#B1A8ED" />
          <rect x="79" y="27" width="66" height="66" rx="3" fill="#F3F1FF" />
          <rect x="96" y="15" width="32" height="16" rx="5" fill="#D2CBFF" />
          <path d="M91 46h40M91 57h25M91 68h16" stroke="#A198E3" />
        </g>
        {name === "search" ? <>
          <path d="m161 82 15 15" strokeWidth="9" />
          <circle cx="146" cy="67" r="23" fill="#D2CBFF" />
          <circle cx="146" cy="67" r="17" fill="#F3F1FF" />
          <path d="M136 66q1-8 9-9" stroke="#B1A8ED" />
        </> : <>
          <circle cx="147" cy="76" r="24" fill="#8275D9" />
          <path d={name === "info" ? "M147 65v1m-3 8h3v13" : "m135 76 8 8 16-17"} stroke="white" strokeWidth="4" />
        </>}
      </>;
  }
}

export function EmptyIllustration({ name }: { name: IllustrationName }) {
  return <svg viewBox="0 0 236 116" fill="none" stroke="#51498B" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <ellipse cx="118" cy="101" rx="96" ry="7" fill="var(--bg-brand)" stroke="none" />
    <Subject name={name} />
    <path d="M201 18q0 12 11 13-11 1-11 13-1-12-12-13 11-1 12-13Z" fill="#FFC09B" stroke="#BE694A" />
    <path d="M28 49v14m-7-7h14m5-30v8m-4-4h8" stroke="#9387DF" />
  </svg>;
}
