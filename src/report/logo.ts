/** The labrats logo (docs/media/logo.svg), for the report's tab icon. */
export const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#6d5ef0"/>
      <stop offset="1" stop-color="#2b2468"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <g transform="translate(256 256) scale(1.06) translate(-274 -240)">
    <!-- tail: from the rump up into the cursor's stem -->
    <path d="M152 350 C 98 342, 80 284, 112 240 C 130 216, 142 202, 142 184" fill="none" stroke="#f6a8bb" stroke-width="15" stroke-linecap="round"/>
    <!-- cursor (tip up-left) -->
    <path d="M96 80 L 96 172 L 118 152 L 134 186 L 152 178 L 136 145 L 166 145 Z" fill="#fbf8f3" stroke="#2b2468" stroke-width="7" stroke-linejoin="round"/>
    <!-- ear (behind the head) -->
    <circle cx="334" cy="250" r="33" fill="#fbf8f3"/>
    <circle cx="334" cy="250" r="20" fill="#f6a8bb"/>
    <!-- body and head, one shape -->
    <path d="M146 364 C 116 310, 160 250, 240 247 C 292 245, 326 254, 352 268 C 380 283, 402 296, 416 308 C 428 318, 424 333, 410 336 C 394 339, 380 344, 362 352 C 342 370, 320 384, 290 388 L 182 390 C 166 390, 152 378, 146 364 Z" fill="#fbf8f3"/>
    <!-- eye, nose -->
    <circle cx="374" cy="292" r="10" fill="#e11d48"/>
    <circle cx="419" cy="320" r="9" fill="#f6a8bb"/>
    <!-- whiskers -->
    <g stroke="#fbf8f3" stroke-width="5" stroke-linecap="round" opacity=".8">
      <path d="M400 326 L 452 306"/><path d="M400 332 L 456 338"/>
    </g>
    <!-- feet -->
    <ellipse cx="200" cy="392" rx="28" ry="12" fill="#f6a8bb"/>
    <ellipse cx="338" cy="380" rx="22" ry="11" fill="#f6a8bb"/>
  </g>
</svg>`;
