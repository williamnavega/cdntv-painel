# API Auth CDN TV

Endpoint proprio para configurar no lado da CDN:

```text
http://179.42.68.108:8097/cdn-auth/auth
```

Autenticacao:

```http
POST /cdn-auth/auth
```

Payload JSON:

```json
{"username":"cliente1","password":"senha","ip":"1.1.1.1"}
```

Autorizacao:

```http
GET /cdn-auth/auth?username=cliente1&ip=1.1.1.1
```

Retornos:

- `200`: autorizado. No GET retorna o pacote cadastrado, por exemplo `Total`.
- `401`: senha invalida ou usuario inativo.
- `404`: usuario inexistente.
