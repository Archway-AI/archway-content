export interface ComponentDoc {
  name: string
  signature: string
  when: string
  modeledInBlocks: boolean
}

export const CMS_COMPONENTS: readonly ComponentDoc[] = [
  {
    name: 'Callout',
    signature: '<Callout type="info|warning|success|error" title="...">text</Callout>',
    when: 'Highlight an aside, tip, warning, or callout note.',
    modeledInBlocks: true,
  },
  {
    name: 'PullQuote',
    signature: '<PullQuote author="Name">quote</PullQuote>',
    when: 'Emphasize a memorable quotation with optional attribution.',
    modeledInBlocks: true,
  },
  {
    name: 'Figure',
    signature: '<Figure src="..." alt="..." width={1200} height={630} caption="..." />',
    when: 'In-body image with alt text, explicit dimensions, and optional caption.',
    modeledInBlocks: true,
  },
  {
    name: 'VideoEmbed',
    signature: '<VideoEmbed url="https://youtu.be/..." />',
    when: 'Embed an external video URL (YouTube, Vimeo, Loom).',
    modeledInBlocks: true,
  },
  {
    name: 'FAQ',
    signature: '<FAQ question="...">answer</FAQ>',
    when: 'Inline question/answer block (prefer frontmatter faq[] when emitting FAQPage schema).',
    modeledInBlocks: false,
  },
  {
    name: 'TLDRBox',
    signature: '<TLDRBox>\n- point\n</TLDRBox>',
    when: 'Top-of-article summary box for scannable takeaways.',
    modeledInBlocks: false,
  },
  {
    name: 'NumberedSteps',
    signature: '<NumberedSteps title="...">\n  <Step number={1}>step</Step>\n</NumberedSteps>',
    when: 'Ordered how-to procedure steps.',
    modeledInBlocks: false,
  },
  {
    name: 'QuickAnswer',
    signature: '<QuickAnswer>\n  The answer, in a sentence or two.\n</QuickAnswer>',
    when: 'Lead a help article with a direct answer before deeper detail.',
    modeledInBlocks: false,
  },
  {
    name: 'PolicySummary',
    signature: '<PolicySummary>\n  The rule, stated plainly.\n</PolicySummary>',
    when: 'Lead a policy help article with the plain-language rule.',
    modeledInBlocks: false,
  },
  {
    name: 'Diagnostic',
    signature: '<Diagnostic title="1. Check configuration" open>\n  What to verify.\n</Diagnostic>',
    when: 'Step-by-step troubleshooting disclosure block.',
    modeledInBlocks: false,
  },
]
