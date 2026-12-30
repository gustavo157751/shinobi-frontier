extends Node
## Cliente HTTP da API do Shinobi Frontier (autoload `ApiClient`).
##
## A sessão da API é um cookie httpOnly (`sf_session` em dev,
## `__Host-sf_session` em produção): o token nunca vem no corpo da
## resposta. Fora do navegador não há cookie jar automático, então este
## cliente captura o `Set-Cookie` do login, guarda o par nome=valor e o
## reenvia no header `Cookie` das chamadas seguintes. A sessão dura 2h
## (SESSION_DURATION_MS na API) e é persistida em `user://session.cfg`
## para reabrir o jogo sem logar de novo; o logout apaga o arquivo e
## também revoga o token no servidor (POST /auth/logout).
##
## Toda rota da API exige o header `Origin` igual ao WEB_ORIGIN
## configurado nela (TrustedFrontendGuard). No editor/desktop declaramos
## a origem de `shinobi/frontend_origin`. No export web, `Origin` e
## `Cookie` são headers proibidos: o navegador usa a origem real da
## página e o cookie jar dele, então o jogo é servido na mesma origem
## da API (proxy reverso de /api) e este cliente deriva a base de
## `window.location.origin`, sem montar esses headers manualmente.

const SESSION_FILE := "user://session.cfg"
const SESSION_COOKIE_NAMES: Array[String] = ["__Host-sf_session", "sf_session"]

var api_url: String = ProjectSettings.get_setting(
	"shinobi/api_url", "http://localhost:3000/api"
)
var frontend_origin: String = ProjectSettings.get_setting(
	"shinobi/frontend_origin", "http://localhost:5173"
)

## Par "nome=valor" do cookie de sessão, ou "" sem sessão.
var session_cookie: String = ""
## Personagem da conta logada (resposta de /auth/login e /auth/me).
var character: Dictionary = {}


func _ready() -> void:
	if is_web():
		var origin := str(JavaScriptBridge.eval("window.location.origin"))
		if not origin.is_empty():
			api_url = origin + "/api"
	else:
		_load_session()


## Export web: o navegador cuida de Origin e do cookie de sessão.
func is_web() -> bool:
	return OS.has_feature("web")


func has_session() -> bool:
	return not session_cookie.is_empty()


## POST /auth/login — em caso de sucesso guarda cookie e personagem.
func login(email: String, password: String) -> Dictionary:
	var result := await _request(
		HTTPClient.METHOD_POST, "/auth/login",
		{"email": email, "password": password}
	)
	if result.ok:
		character = result.data.get("character", {})
	return result


## POST /auth/register — não cria sessão: a conta só entra depois de
## confirmar o e-mail pelo link enviado pela API.
func register(
	email: String, password: String, character_name: String, path: String
) -> Dictionary:
	return await _request(
		HTTPClient.METHOD_POST, "/auth/register",
		{
			"email": email,
			"password": password,
			"characterName": character_name,
			"path": path,
		}
	)


## POST /auth/verify/resend — reenvia o link de confirmação de e-mail.
func resend_verification(email: String) -> Dictionary:
	return await _request(
		HTTPClient.METHOD_POST, "/auth/verify/resend", {"email": email}
	)


## POST /auth/verify — confirma o e-mail com o token do link
## (24 h, uso único). Não cria sessão: depois é preciso entrar.
func verify_email(token: String) -> Dictionary:
	return await _request(
		HTTPClient.METHOD_POST, "/auth/verify", {"token": token}
	)


## POST /auth/password/reset/request — pede o link de redefinição.
## Responde sucesso sempre, mesmo sem conta, para não vazar cadastro.
func request_password_reset(email: String) -> Dictionary:
	return await _request(
		HTTPClient.METHOD_POST, "/auth/password/reset/request",
		{"email": email}
	)


## POST /auth/password/reset/confirm — troca a senha com o token do
## link (1 h, uso único) e invalida todas as sessões da conta.
func confirm_password_reset(token: String, new_password: String) -> Dictionary:
	return await _request(
		HTTPClient.METHOD_POST, "/auth/password/reset/confirm",
		{"token": token, "newPassword": new_password}
	)


## GET /auth/me — restaura/atualiza a sessão. 401 = sem sessão válida.
func me() -> Dictionary:
	var result := await _request(HTTPClient.METHOD_GET, "/auth/me")
	if result.ok:
		character = result.data.get("character", {})
	elif result.status == 401:
		_clear_session()
	return result


## POST /auth/logout — revoga o token no servidor e limpa a sessão local.
func logout() -> Dictionary:
	var result := await _request(HTTPClient.METHOD_POST, "/auth/logout")
	_clear_session()
	character = {}
	return result


## Identificador desta abertura do hub para a presença via HTTP.
## Gerado uma vez por execução do jogo; o servidor prefixa com "http:"
## para não colidir com os ids de socket do cliente web.
var presence_connection_id: String = ""


func _ensure_presence_id() -> String:
	if presence_connection_id.is_empty():
		var rng := RandomNumberGenerator.new()
		rng.randomize()
		presence_connection_id = "godot-%d-%d" % [
			Time.get_unix_time_from_system(), rng.randi_range(100000, 999999)
		]
	return presence_connection_id


## POST /world/presence/join — entra na contagem de online do hub.
func presence_join() -> Dictionary:
	return await _request(
		HTTPClient.METHOD_POST, "/world/presence/join",
		{"connectionId": _ensure_presence_id()}
	)


## POST /world/presence/heartbeat — renova o TTL (60s) e devolve o
## snapshot {online, store, updatedAt}. Chamar a cada ~15s no hub.
func presence_heartbeat() -> Dictionary:
	return await _request(
		HTTPClient.METHOD_POST, "/world/presence/heartbeat",
		{"connectionId": _ensure_presence_id()}
	)


## POST /world/presence/leave — sai da contagem (logout/fechar o hub).
## Sem leave, a presença expira sozinha pelo TTL.
func presence_leave() -> Dictionary:
	if presence_connection_id.is_empty():
		return {"ok": true, "status": 0, "data": {}, "message": ""}
	var result := await _request(
		HTTPClient.METHOD_POST, "/world/presence/leave",
		{"connectionId": presence_connection_id}
	)
	presence_connection_id = ""
	return result


## GET /combat/current — batalha ativa da conta, ou battle null.
func combat_current() -> Dictionary:
	return await _request(HTTPClient.METHOD_GET, "/combat/current")


## POST /combat/start — inicia treino (10 de energia). Se já houver
## batalha ativa, devolve a existente sem cobrar de novo.
func combat_start() -> Dictionary:
	var result := await _request(HTTPClient.METHOD_POST, "/combat/start")
	if result.ok and result.data.has("character"):
		character = result.data.get("character", character)
	return result


## POST /combat/action — action: "strike" | "technique" | "guard".
## A resposta traz battle, character e reward (null até encerrar).
func combat_action(action: String) -> Dictionary:
	var result := await _request(
		HTTPClient.METHOD_POST, "/combat/action", {"action": action}
	)
	if result.ok and result.data.has("character"):
		character = result.data.get("character", character)
	return result


## POST /combat/forfeit — desiste do confronto (DEFEAT, sem recompensa;
## missão volta ao quadro).
func combat_forfeit() -> Dictionary:
	var result := await _request(HTTPClient.METHOD_POST, "/combat/forfeit")
	if result.ok and result.data.has("character"):
		character = result.data.get("character", character)
	return result


## GET /missions — nível, energia, missão ativa e lista de missões
## com estado (AVAILABLE/ACTIVE/COMPLETED), bloqueio e recompensas.
func missions_overview() -> Dictionary:
	return await _request(HTTPClient.METHOD_GET, "/missions")


## POST /missions/accept — aceita a missão (debita energia uma vez)
## e cria a batalha; a tela de combate retoma via /combat/current.
func missions_accept(mission_code: String) -> Dictionary:
	var result := await _request(
		HTTPClient.METHOD_POST, "/missions/accept",
		{"missionCode": mission_code}
	)
	if result.ok and result.data.has("character"):
		character = result.data.get("character", character)
	return result


## GET /roster — ryō, poder, bônus, slots da formação e roster
## recrutado e catálogo recrutável (só quem ainda não é da equipe).
func roster_overview() -> Dictionary:
	return await _request(HTTPClient.METHOD_GET, "/roster")


## PUT /roster/formation — salva os slots posicionados
## ([{position, ninjaCode}]); devolve o overview atualizado, com o
## bônus recalculado pelo servidor.
func roster_set_formation(slots: Array) -> Dictionary:
	return await _request(
		HTTPClient.METHOD_PUT, "/roster/formation", {"slots": slots}
	)


## POST /roster/recruit — recruta pelo custo em ryō; a resposta
## traz o personagem atualizado e o ninja recrutado.
func roster_recruit(ninja_code: String) -> Dictionary:
	var result := await _request(
		HTTPClient.METHOD_POST, "/roster/recruit", {"ninjaCode": ninja_code}
	)
	if result.ok and result.data.has("character"):
		character = result.data.get("character", character)
	return result


## GET /inventory — energia atual/máxima e itens possuídos com
## quantidade, raridade, descrição e efeito (consumíveis).
func inventory_overview() -> Dictionary:
	return await _request(HTTPClient.METHOD_GET, "/inventory")


## POST /inventory/use — consome um consumível e restaura energia;
## a resposta traz item, energia restaurada e o personagem atualizado.
func inventory_use(item_code: String) -> Dictionary:
	var result := await _request(
		HTTPClient.METHOD_POST, "/inventory/use", {"itemCode": item_code}
	)
	if result.ok and result.data.has("character"):
		character = result.data.get("character", character)
	return result


## GET /crafting — nível, ryō, energia e receitas com insumos
## possuídos/necessários, custo, bloqueio e disponibilidade.
func crafting_overview() -> Dictionary:
	return await _request(HTTPClient.METHOD_GET, "/crafting")


## POST /crafting/craft — forja a receita consumindo insumos e ryō;
## a resposta traz receita, resultado e o personagem atualizado.
func crafting_craft(recipe_code: String) -> Dictionary:
	var result := await _request(
		HTTPClient.METHOD_POST, "/crafting/craft", {"recipeCode": recipe_code}
	)
	if result.ok and result.data.has("character"):
		character = result.data.get("character", character)
	return result


## GET /talents — caminho, nível, pontos e talentos por degrau com
## estado (aprendido, disponível, bloqueado) calculado no servidor.
func talents_overview() -> Dictionary:
	return await _request(HTTPClient.METHOD_GET, "/talents")


## POST /talents/learn — aprende o talento gastando o ponto; a
## resposta traz o talento e o personagem atualizado.
func talents_learn(talent_code: String) -> Dictionary:
	var result := await _request(
		HTTPClient.METHOD_POST, "/talents/learn", {"talentCode": talent_code}
	)
	if result.ok and result.data.has("character"):
		character = result.data.get("character", character)
	return result


## Faz uma chamada JSON à API.
## Retorna {ok: bool, status: int, data: Dictionary, message: String}.
## `status` 0 significa que a API nem respondeu (servidor fora do ar,
## URL errada etc.); `message` já vem pronta para mostrar ao jogador.
func _request(method: int, path: String, body: Dictionary = {}) -> Dictionary:
	var http := HTTPRequest.new()
	http.timeout = 15.0
	add_child(http)

	var headers := PackedStringArray([
		"Content-Type: application/json",
		"Accept: application/json",
	])
	if not is_web():
		headers.append("Origin: " + frontend_origin)
		if has_session():
			headers.append("Cookie: " + session_cookie)

	var payload := "" if body.is_empty() else JSON.stringify(body)
	var err := http.request(api_url + path, headers, method, payload)
	if err != OK:
		http.queue_free()
		return _failure(0, "Não foi possível montar a requisição para a API.")

	var response: Array = await http.request_completed
	http.queue_free()

	var result_code: int = response[0]
	var status: int = response[1]
	var response_headers: PackedStringArray = response[2]
	var response_body: PackedByteArray = response[3]

	if result_code != HTTPRequest.RESULT_SUCCESS:
		return _failure(
			0,
			"Não foi possível alcançar a API em %s. Confira se o servidor está online." % api_url
		)

	if not is_web():
		_capture_session_cookie(response_headers)

	var data: Dictionary = {}
	var text := response_body.get_string_from_utf8()
	if not text.is_empty():
		var parsed: Variant = JSON.parse_string(text)
		if parsed is Dictionary:
			data = parsed

	if status >= 200 and status < 300:
		return {"ok": true, "status": status, "data": data, "message": ""}

	return _failure(status, _error_message(data, status), data)


func _failure(status: int, message: String, data: Dictionary = {}) -> Dictionary:
	return {"ok": false, "status": status, "data": data, "message": message}


## Erros do NestJS vêm como {"message": "..."} ou {"message": ["...", ...]}
## (validação de DTO). Junta tudo numa frase só para a UI.
func _error_message(data: Dictionary, status: int) -> String:
	var message: Variant = data.get("message", "")
	if message is Array:
		var parts: Array[String] = []
		for item in message:
			parts.append(str(item))
		if not parts.is_empty():
			return "\n".join(parts)
	elif message is String and not message.is_empty():
		return message
	return "A API respondeu com erro %d." % status


## Procura o cookie de sessão num header Set-Cookie e guarda "nome=valor".
## Um Set-Cookie de limpeza (logout, valor vazio) apaga a sessão local.
func _capture_session_cookie(headers: PackedStringArray) -> void:
	for header in headers:
		if not header.to_lower().begins_with("set-cookie:"):
			continue
		var pair := header.substr("set-cookie:".length()).strip_edges()
		pair = pair.split(";")[0].strip_edges()
		var eq := pair.find("=")
		if eq <= 0:
			continue
		var name := pair.substr(0, eq)
		if name in SESSION_COOKIE_NAMES:
			if pair.substr(eq + 1).is_empty():
				_clear_session()
			else:
				session_cookie = pair
				_save_session()


func _save_session() -> void:
	var config := ConfigFile.new()
	config.set_value("session", "cookie", session_cookie)
	config.save(SESSION_FILE)


func _load_session() -> void:
	var config := ConfigFile.new()
	if config.load(SESSION_FILE) == OK:
		session_cookie = str(config.get_value("session", "cookie", ""))


func _clear_session() -> void:
	session_cookie = ""
	if FileAccess.file_exists(SESSION_FILE):
		DirAccess.remove_absolute(SESSION_FILE)



