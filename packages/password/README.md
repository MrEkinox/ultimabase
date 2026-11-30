# @ultimabase/password

A sign-in method for `@ultimabase/auth`: a user signs up and signs in with an email and a password, hashed with Argon2id.

```bash
npm i @ultimabase/password
```

A client signs in, and gets its user back:

<!-- examples/password-sign-in/src/requests/sign-in.graphql -->

```graphql
mutation ($input: SignInInput!) {
	signIn(input: $input) {
		user {
			name
		}
	}
}
```

Documentation: [Password](https://ultimabase.dev/docs/password). The full example, with its tests: [`examples/password-sign-in`](https://github.com/MrEkinox/ultimabase/tree/main/examples/password-sign-in).
