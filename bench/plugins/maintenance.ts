// maintenance (D-205): what its gate adds to each request while off, and its
// answer while on, over a real loopback socket: the HTTP plugin exports no
// handler to call in process.
import { httpPlugin, routes } from '@ultimabase/http'
import { maintenancePlugin } from '@ultimabase/maintenance'
import { defineApp } from 'ultimabase'
import type { Case, Running, Suite } from './shared.ts'

const masterKey = 'bench-master-key'
const notes = routes().get('/notes', (c) => c.json([]))

const off = 'GET a plain route, maintenance off'

/** A GET of the route, its body read; anything but `status` throws. */
async function got(origin: string, status: number): Promise<string> {
	const response = await fetch(`${origin}/notes`)
	const body = await response.text()
	if (response.status !== status) {
		throw new Error(`GET /notes answered ${response.status}: ${body}`)
	}
	return body
}

const plain = ({ origin }: Running): Case => ({
	name: off,
	run: async () => got(origin, 200),
})

export const maintenanceSuite: Suite = {
	plugin: 'maintenance',
	with: {
		app: (database, logger) =>
			defineApp({
				database,
				plugins: [
					httpPlugin({ port: 0, routes: [notes] }),
					maintenancePlugin(),
				],
				models: [],
				masterKey,
				logger,
			}),
		cases: async (running) => {
			let locked = false
			return [
				plain(running),
				{
					name: 'GET a plain route, maintenance on (503)',
					// Locked once, through its route, before the first run.
					prepare: async () => {
						if (locked) return ''
						const response = await fetch(
							`${running.origin}/_ultimabase/maintenance`,
							{
								method: 'PUT',
								headers: {
									'content-type': 'application/json',
									'x-ultimabase-master-key': masterKey,
								},
								body: JSON.stringify({ enabled: true }),
							},
						)
						await response.text()
						if (response.status !== 200) {
							throw new Error(`The lock answered ${response.status}.`)
						}
						locked = true
						return ''
					},
					run: async () => got(running.origin, 503),
				},
			]
		},
	},
	without: {
		app: (database, logger) =>
			defineApp({
				database,
				plugins: [httpPlugin({ port: 0, routes: [notes] })],
				models: [],
				logger,
			}),
		cases: async (running) => [plain(running)],
	},
}
