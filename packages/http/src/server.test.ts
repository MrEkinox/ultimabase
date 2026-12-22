// What a stop waits for (D-106, D-395) and the streams it ends (D-205).
import { ServerResponse } from 'node:http'
import { connect } from 'node:net'
import { expect, it, vi } from 'vitest'
import type { Logger } from 'ultimabase'
import { closeStreams, listening, serverOf, shutdown } from './server.ts'

const logger: Logger = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	child: () => logger,
}

it('awaits every running request, not the first answered', async () => {
	const release: (() => void)[] = []
	const server = serverOf(async () => {
		await new Promise<void>((done) => release.push(done))
		return new Response('ok')
	})
	const port = await listening(server, 0)
	const requests = [1, 2].map(async () => fetch(`http://localhost:${port}/`))
	await vi.waitFor(() => expect(release).toHaveLength(2))
	const { answered, closed } = shutdown(server, logger, new Map())
	const over = vi.fn<() => void>()
	const ended = answered.finally(over)
	release[0]?.()
	await Promise.race(requests)
	await new Promise((done) => setTimeout(done, 50))
	const calls = over.mock.calls.length
	release[1]?.()
	await Promise.all([...requests, ended, closed])
	expect(calls).toBe(0)
})

it('stops after 10 seconds, though a handler never returns', async () => {
	let running = false
	const server = serverOf(async () => {
		running = true
		return new Promise(() => undefined)
	})
	const port = await listening(server, 0)
	const cut = fetch(`http://localhost:${port}/`).catch(() => 'cut')
	await vi.waitFor(() => expect(running).toBe(true))
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
	const { answered } = shutdown(server, logger, new Map())
	await vi.advanceTimersByTimeAsync(10_000)
	vi.useRealTimers()
	expect(await cut).toBe('cut')
	await answered
})

it('holds no stream whose client left before it was answered', async () => {
	const responses: ServerResponse[] = []
	let answer: (() => void) | undefined
	const answered = new Promise<void>((done) => {
		answer = done
	})
	const server = serverOf(async (_, env) => {
		if (env.outgoing instanceof ServerResponse) responses.push(env.outgoing)
		await answered
		return new Response(new ReadableStream(), {
			headers: { 'content-type': 'text/event-stream' },
		})
	})
	const port = await listening(server, 0)
	const client = connect(port, 'localhost', () => {
		client.write('GET / HTTP/1.1\r\nhost: localhost\r\n\r\n')
	})
	await vi.waitFor(() => expect(responses).toHaveLength(1))
	const [outgoing] = responses
	if (outgoing === undefined) throw new Error('No response.')
	const left = new Promise((done) => outgoing.once('close', done))
	client.destroy()
	await left
	answer?.()
	await new Promise((done) => setTimeout(done, 20))
	const destroy = vi.spyOn(outgoing, 'destroy')
	closeStreams(server)
	expect(destroy).not.toHaveBeenCalled()
	await shutdown(server, logger, new Map()).closed
})

it('ends the stream whose handler still worked as the others ended', async () => {
	const release: (() => void)[] = []
	const server = serverOf(async () => {
		await new Promise<void>((done) => release.push(done))
		return new Response(new ReadableStream(), {
			headers: { 'content-type': 'text/event-stream' },
		})
	})
	const port = await listening(server, 0)
	const ask = async () =>
		fetch(`http://localhost:${port}/`).then(
			({ status }) => status,
			() => 'cut',
		)
	const during = ask()
	await vi.waitFor(() => expect(release).toHaveLength(1))
	closeStreams(server)
	const after = ask()
	await vi.waitFor(() => expect(release).toHaveLength(2))
	for (const go of release) go()
	expect(await Promise.all([during, after])).toEqual(['cut', 200])
	closeStreams(server)
	await shutdown(server, logger, new Map()).closed
})
