export interface HowToDescriptor {
  name?: string
  steps: { text: string }[]
}
export interface FaqDescriptor {
  question: string
  answer: string
}
export interface GeoDescriptors {
  howTos: HowToDescriptor[]
  faqs: FaqDescriptor[]
  hasTldr: boolean
}
