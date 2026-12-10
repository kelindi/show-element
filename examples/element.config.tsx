import type { ReactNode } from 'react'

interface WrapperProps {
  children: ReactNode
  theme: 'light' | 'dark'
}

export default {
  wrapper: ({ children, theme }: WrapperProps) => (
    <div className="preview-stage" data-wrapper-theme={theme}>
      {children}
    </div>
  ),
}
