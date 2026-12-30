import React from 'react'
import { api } from '../lib/ipc'

interface ErrorBoundaryState {
  hasError: boolean
  message: string
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props)
    this.state = { hasError: false, message: '' }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Erreur inattendue dans l’interface.'
    }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    try {
      const stack = (info.componentStack || '').slice(0, 300)
      void api().logs.write('error', 'react', `${error.message} ${stack}`.trim())
    } catch {
      // preload bridge unavailable
    }
  }

  render(): React.ReactNode {
    if (!this.state.hasError) return this.props.children

    return (
      <div className="flex min-h-screen items-center justify-center bg-surface p-8 text-gray-100">
        <div className="max-w-lg rounded-2xl border border-white/10 bg-surface-raised p-6 text-center shadow-xl">
          <h1 className="text-lg font-semibold text-white">
            L’interface Zapp a rencontré une erreur
          </h1>
          <p className="mt-2 text-sm text-gray-400">
            Vos réglages, identifiants et téléchargements n’ont pas été affectés.
          </p>
          {this.state.message && (
            <p className="mt-3 rounded-lg bg-black/30 p-3 font-mono text-xs text-red-300">
              {this.state.message}
            </p>
          )}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-accent-fg hover:bg-accent-hover"
          >
            Recharger l’application
          </button>
        </div>
      </div>
    )
  }
}
