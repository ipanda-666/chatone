type BackHandler = () => boolean

const stack: Array<{ id: number; handler: BackHandler }> = []
let nextId = 1

export function pushBackHandler(handler: BackHandler): () => void {
  const id = nextId++
  stack.push({ id, handler })
  return () => {
    const idx = stack.findIndex((item) => item.id === id)
    if (idx >= 0) stack.splice(idx, 1)
  }
}

export function dispatchBackHandlers(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    try {
      if (stack[i].handler()) return true
    } catch {
      // continue down stack
    }
  }
  return false
}
