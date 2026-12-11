/**
 * Original manual-review checklists. Outcomes are human judgements: they never change automated results
 * or the automated-check score.
 */
export interface GuidedCheck {
  id: string;
  group: string;
  title: string;
  /** What to do, in order. */
  steps: string[];
  /** What counts as a failure. */
  failWhen: string;
  /** WCAG 2.2 success criteria (number and short name). */
  criteria: { sc: string; name: string; level: 'A' | 'AA' | 'AAA' }[];
  /** Panel tools that help with this check. */
  tools: Array<'structure' | 'keyboard' | 'contrast' | 'issues'>;
}

const W = 'https://www.w3.org/WAI/WCAG22/Understanding/';

export const GUIDED_CHECKS: readonly GuidedCheck[] = [
  {
    id: 'alternatives',
    group: 'Content',
    title: 'Images and icons have meaningful alternatives',
    steps: [
      'Open Structure → Images and review each computed name.',
      'For informative images, confirm the name conveys the same information or function as the image.',
      'For decorative images, confirm they are hidden from assistive technology (empty alt or aria-hidden).',
      'Check icon-only buttons and links: the name should describe the action, not the icon.',
    ],
    failWhen: 'An informative image or icon control has a missing, generic (e.g. "image", a file name) or misleading name.',
    criteria: [{ sc: '1.1.1', name: 'Non-text Content', level: 'A' }],
    tools: ['structure'],
  },
  {
    id: 'reading-order',
    group: 'Content',
    title: 'Reading order and headings make sense',
    steps: [
      'Open Structure → Headings and read the outline: it should describe the page sections in order.',
      'Open Structure → Landmarks and confirm main content, navigation and footer regions are identified.',
      'Compare the DOM order with the visual order, especially for multi-column or reordered (flex/grid) layouts.',
    ],
    failWhen: 'Content is announced in an order that changes its meaning, or headings do not reflect the visual structure.',
    criteria: [
      { sc: '1.3.1', name: 'Info and Relationships', level: 'A' },
      { sc: '1.3.2', name: 'Meaningful Sequence', level: 'A' },
      { sc: '2.4.6', name: 'Headings and Labels', level: 'AA' },
    ],
    tools: ['structure'],
  },
  {
    id: 'focus-order',
    group: 'Keyboard',
    title: 'Focus order is logical',
    steps: [
      'Open Keyboard, compute the estimated tab order and show the numbered overlay.',
      'Start focus recording, then press Tab and Shift+Tab through the page yourself.',
      'Compare observed focus with the estimated order and the visual layout; note positive tabindex values.',
    ],
    failWhen: 'Focus jumps in an order that disrupts meaning or operation, or reaches hidden/off-screen content.',
    criteria: [{ sc: '2.4.3', name: 'Focus Order', level: 'A' }],
    tools: ['keyboard'],
  },
  {
    id: 'focus-visible',
    group: 'Keyboard',
    title: 'Focus is always visible and not hidden',
    steps: [
      'Tab through every interactive element and watch for a clear focus indicator.',
      'Check that sticky headers, cookie banners or overlays never fully cover the focused element.',
      'Use the Contrast calculator (non-text 3:1) to compare the indicator against adjacent colours when unsure.',
    ],
    failWhen: 'A focused element has no visible indicator, or is completely obscured by other content.',
    criteria: [
      { sc: '2.4.7', name: 'Focus Visible', level: 'AA' },
      { sc: '2.4.11', name: 'Focus Not Obscured (Minimum)', level: 'AA' },
      { sc: '1.4.11', name: 'Non-text Contrast', level: 'AA' },
    ],
    tools: ['keyboard', 'contrast'],
  },
  {
    id: 'keyboard-operation',
    group: 'Keyboard',
    title: 'Everything works from the keyboard without traps',
    steps: [
      'Operate menus, carousels, accordions, tabs, sliders and custom widgets with Tab, Enter, Space, arrows and Escape.',
      'Confirm every action available with a mouse is available with the keyboard.',
      'Confirm you can always move focus away from every component (no keyboard trap).',
    ],
    failWhen: 'A function needs a mouse, or focus cannot leave a component using standard keys.',
    criteria: [
      { sc: '2.1.1', name: 'Keyboard', level: 'A' },
      { sc: '2.1.2', name: 'No Keyboard Trap', level: 'A' },
    ],
    tools: ['keyboard'],
  },
  {
    id: 'dialogs',
    group: 'Interaction',
    title: 'Dialogs and overlays manage focus',
    steps: [
      'Open each dialog, drawer or mini-cart. Focus should move into it.',
      'While open, Tab should stay within the dialog; content behind it should not be reachable.',
      'Escape (or a visible close button) closes it, and focus returns to the control that opened it.',
      'Scan the open state with "Scan selected element" on the dialog to check its name and role.',
    ],
    failWhen: 'Focus stays behind the dialog, escapes it while open, or is lost when it closes.',
    criteria: [
      { sc: '2.4.3', name: 'Focus Order', level: 'A' },
      { sc: '4.1.2', name: 'Name, Role, Value', level: 'A' },
    ],
    tools: ['keyboard', 'issues'],
  },
  {
    id: 'form-errors',
    group: 'Interaction',
    title: 'Form errors are identified and explained',
    steps: [
      'Submit forms empty and with invalid data.',
      'Check that each error is shown in text, names the field and explains how to fix it.',
      'Open Structure → Forms: invalid fields should be flagged and reference their error message.',
      'Confirm the error is announced or focus moves to it.',
    ],
    failWhen: 'Errors are indicated only by colour, are not associated with their field, or give no guidance.',
    criteria: [
      { sc: '3.3.1', name: 'Error Identification', level: 'A' },
      { sc: '3.3.2', name: 'Labels or Instructions', level: 'A' },
      { sc: '3.3.3', name: 'Error Suggestion', level: 'AA' },
    ],
    tools: ['structure'],
  },
  {
    id: 'zoom-reflow',
    group: 'Visual',
    title: 'Zoom, reflow and text spacing',
    steps: [
      'Zoom the browser to 200%: all content and functions should remain available.',
      'Set the viewport to 320 CSS pixels wide (or zoom to 400%): content should reflow without horizontal scrolling.',
      'Apply increased line, paragraph, letter and word spacing (e.g. with a bookmarklet) and check nothing is clipped.',
    ],
    failWhen: 'Content is cut off, overlaps, or needs two-dimensional scrolling at these settings.',
    criteria: [
      { sc: '1.4.4', name: 'Resize Text', level: 'AA' },
      { sc: '1.4.10', name: 'Reflow', level: 'AA' },
      { sc: '1.4.12', name: 'Text Spacing', level: 'AA' },
    ],
    tools: [],
  },
  {
    id: 'motion',
    group: 'Visual',
    title: 'Motion can be paused and respects preferences',
    steps: [
      'Find auto-playing carousels, videos and animations that last more than five seconds.',
      'Confirm each can be paused, stopped or hidden.',
      'Enable "reduce motion" in the operating system and reload: non-essential motion should be reduced.',
    ],
    failWhen: 'Moving or auto-updating content cannot be paused, or content flashes more than three times per second.',
    criteria: [
      { sc: '2.2.2', name: 'Pause, Stop, Hide', level: 'A' },
      { sc: '2.3.1', name: 'Three Flashes or Below Threshold', level: 'A' },
    ],
    tools: [],
  },
  {
    id: 'media',
    group: 'Content',
    title: 'Media has captions and transcripts',
    steps: [
      'Play each video with speech: captions should be available and accurate.',
      'Check pre-recorded audio has a transcript.',
      'Check important visual-only information in videos is described.',
    ],
    failWhen: 'Spoken content has no captions, or audio-only content has no text alternative.',
    criteria: [
      { sc: '1.2.1', name: 'Audio-only and Video-only (Prerecorded)', level: 'A' },
      { sc: '1.2.2', name: 'Captions (Prerecorded)', level: 'A' },
      { sc: '1.2.5', name: 'Audio Description (Prerecorded)', level: 'AA' },
    ],
    tools: [],
  },
];

export function understandingUrl(name: string): string {
  return `${W}${name
    .toLowerCase()
    .replace(/[(),]/g, '')
    .replace(/\s+/g, '-')}.html`;
}
