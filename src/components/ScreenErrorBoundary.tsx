import React from 'react';

interface Props {
  children: React.ReactNode;
}

/** Keeps one broken screen from taking the whole app down to an empty page. */
export class ScreenErrorBoundary extends React.Component<Props, { failed: boolean }> {
  declare props: Readonly<Props>;
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('Screen failed to render', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="mx-auto max-w-md px-4 py-16 text-center space-y-4">
        <h1 className="font-display text-xl font-bold text-ink">This page didn&rsquo;t open</h1>
        <p className="text-sm text-ink-muted">Your money is safe. Reload to try again.</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="h-11 px-6 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
        >
          Reload
        </button>
      </div>
    );
  }
}
