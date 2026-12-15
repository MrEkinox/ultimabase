// The time zones `Intl` names by a name older than the database may know
// (D-452): a server whose time zone data leaves out the old names, as
// Debian's since 2025, knows only the current one.
import { InvalidQuery } from 'ultimabase'

const renamed = new Map(
	Object.entries({
		'africa/asmera': 'Africa/Asmara',
		'america/buenos_aires': 'America/Argentina/Buenos_Aires',
		'america/catamarca': 'America/Argentina/Catamarca',
		'america/cordoba': 'America/Argentina/Cordoba',
		'america/godthab': 'America/Nuuk',
		'america/indianapolis': 'America/Indiana/Indianapolis',
		'america/jujuy': 'America/Argentina/Jujuy',
		'america/louisville': 'America/Kentucky/Louisville',
		'america/mendoza': 'America/Argentina/Mendoza',
		'asia/calcutta': 'Asia/Kolkata',
		'asia/katmandu': 'Asia/Kathmandu',
		'asia/rangoon': 'Asia/Yangon',
		'asia/saigon': 'Asia/Ho_Chi_Minh',
		'atlantic/faeroe': 'Atlantic/Faroe',
		'europe/kiev': 'Europe/Kyiv',
		'pacific/enderbury': 'Pacific/Kanton',
		'pacific/ponape': 'Pacific/Pohnpei',
		'pacific/truk': 'Pacific/Chuuk',
	}),
)

/** The name of `timeZone` the database knows. */
export function zoneNamed(timeZone: string): string {
	return renamed.get(timeZone.toLowerCase()) ?? timeZone
}

/** A time zone the database does not know, 22023, as a refused query. */
export function unknownZone(error: unknown, timeZone: string): unknown {
	const code =
		error instanceof Error && 'code' in error ? error.code : undefined
	if (code !== '22023') return error
	return new InvalidQuery(
		'timeZone',
		`The database does not know the time zone ${timeZone}: use its current IANA name.`,
	)
}
