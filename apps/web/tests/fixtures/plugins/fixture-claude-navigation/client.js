window.__ModuleLoader__.load({
  id: '@fixture/claude-navigation',
  factory() {
    return {
      inject: ['layout', 'slots'],
      apply(ctx) {
        ctx.effect(() => {
          window.__selectClaudeTestPanel = () => {
            if (!ctx.slots.entries('main').some(entry => entry.options.key === 'hi-buddy-claude')) return false
            ctx.layout.selectPanel('hi-buddy-claude')
            return true
          }
          return () => { delete window.__selectClaudeTestPanel }
        }, 'fixture: Claude test navigation')
      },
    }
  },
})
