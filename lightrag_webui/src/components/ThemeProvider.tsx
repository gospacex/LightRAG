import { useEffect } from 'react'
import { ThemeProviderContext } from '@/contexts/ThemeProviderContext'
import { useSettingsStore, type Theme } from '@/stores/settings'

type ThemeProviderProps = {
  children: React.ReactNode
  /** Palette when the shared setting is still 'system'; the /workspace board
   *  is dark-first (view/index.html), the admin entry follows the OS. */
  defaultTheme?: Theme
}

/**
 * Component that provides the theme state and setter function to its children.
 */
export default function ThemeProvider({ children, defaultTheme, ...props }: ThemeProviderProps) {
  const theme = useSettingsStore.use.theme()
  const setTheme = useSettingsStore.use.setTheme()

  useEffect(() => {
    const root = window.document.documentElement
    root.classList.remove('light', 'dark')

    if (theme === 'system' && defaultTheme) {
      root.classList.add(defaultTheme)
      return
    }

    if (theme === 'system') {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
      const handleChange = (e: MediaQueryListEvent) => {
        root.classList.remove('light', 'dark')
        root.classList.add(e.matches ? 'dark' : 'light')
      }

      root.classList.add(mediaQuery.matches ? 'dark' : 'light')
      mediaQuery.addEventListener('change', handleChange)

      return () => mediaQuery.removeEventListener('change', handleChange)
    } else {
      root.classList.add(theme)
    }
  }, [theme, defaultTheme])

  const value = {
    theme,
    setTheme
  }

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  )
}
