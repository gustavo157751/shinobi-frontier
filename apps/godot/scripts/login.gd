extends Control
## Tela de entrada: login e registro contra a API real.
##
## Espelha o fluxo do cliente React (apps/web/src/App.tsx): o registro
## não cria sessão — a conta só entra depois de confirmar o e-mail pelo
## link; login de conta não confirmada responde 403 e oferece o reenvio
## do link. No export web, os links de e-mail (/verify-email e
## /reset-password, com ?token=) são consumidos aqui no boot: o token
## sai da URL na hora e a confirmação/redefinição vai para a API. Se
## já houver sessão (cookie salvo no editor/nativo, cookie jar do
## navegador no export web), tenta restaurar com GET /auth/me e pula
## direto para a tela do personagem.

const PATHS: Array = [
	["SHADOW_BLADE", "Lâmina das Sombras"],
	["FLAME_EYE", "Olho das Chamas"],
	["WIND_DANCER", "Dançarina dos Ventos"],
	["WATER_CLAW", "Garra das Águas"],
	["STONE_FIST", "Punho de Pedra"],
]

var _mode := "login" # "login", "register" ou "reset" (nova senha pelo link)
var _busy := false
var _reset_token := ""

@onready var _email: LineEdit = %Email
@onready var _password: LineEdit = %Password
@onready var _character_name: LineEdit = %CharacterName
@onready var _path_option: OptionButton = %PathOption
@onready var _register_fields: VBoxContainer = %RegisterFields
@onready var _submit: Button = %Submit
@onready var _toggle_mode: Button = %ToggleMode
@onready var _resend: Button = %Resend
@onready var _forgot: Button = %Forgot
@onready var _confirm_password: LineEdit = %ConfirmPassword
@onready var _message: Label = %Message


func _ready() -> void:
	for path in PATHS:
		_path_option.add_item(path[1])
	_submit.pressed.connect(_on_submit_pressed)
	_toggle_mode.pressed.connect(_on_toggle_mode_pressed)
	_resend.pressed.connect(_on_resend_pressed)
	_forgot.pressed.connect(_on_forgot_pressed)
	_password.text_submitted.connect(func(_text: String) -> void: _on_submit_pressed())
	_apply_mode()

	if await _consume_email_link():
		return
	if ApiClient.has_session() or ApiClient.is_web():
		_set_busy(true, "Restaurando sessão...")
		var result := await ApiClient.me()
		if result.ok and not ApiClient.character.is_empty():
			_go_to_character()
			return
		_set_busy(false, "")


func _apply_mode() -> void:
	var registering := _mode == "register"
	var resetting := _mode == "reset"
	_register_fields.visible = registering
	_email.visible = not resetting
	_confirm_password.visible = resetting
	_forgot.visible = _mode == "login"
	_password.placeholder_text = "Nova senha" if resetting else "Senha"
	_submit.text = (
		"Redefinir senha" if resetting else "Criar conta" if registering else "Entrar"
	)
	_toggle_mode.text = (
		"Voltar ao login" if resetting
		else "Já tenho conta — entrar" if registering
		else "Não tenho conta — registrar"
	)


func _on_toggle_mode_pressed() -> void:
	_mode = "login" if _mode != "login" else "register"
	_reset_token = ""
	_password.text = ""
	_confirm_password.text = ""
	_resend.visible = false
	_message.text = ""
	_apply_mode()


func _on_submit_pressed() -> void:
	if _busy:
		return
	if _mode == "reset":
		await _submit_reset()
		return
	var email := _email.text.strip_edges()
	var password := _password.text
	if email.is_empty() or password.is_empty():
		_message.text = "Preencha e-mail e senha."
		return

	_set_busy(true, "Conectando...")
	if _mode == "register":
		var path: String = PATHS[_path_option.selected][0]
		var result := await ApiClient.register(
			email, password, _character_name.text.strip_edges(), path
		)
		_set_busy(false, "")
		if result.ok:
			_password.text = ""
			_resend.visible = true
			_message.text = "Conta criada! Enviamos um link de confirmação para o seu e-mail."
		else:
			_message.text = result.message
		return

	var result := await ApiClient.login(email, password)
	_set_busy(false, "")
	if result.ok:
		_password.text = ""
		_go_to_character()
	elif result.status == 403:
		# 403 no login = e-mail ainda não confirmado: oferece o reenvio.
		_resend.visible = true
		_message.text = "Confirme seu e-mail antes de entrar. Não recebeu o link? Peça um novo abaixo."
	else:
		_message.text = result.message


func _on_resend_pressed() -> void:
	if _busy:
		return
	var email := _email.text.strip_edges()
	if email.is_empty():
		_message.text = "Preencha o e-mail para reenviar o link."
		return
	_set_busy(true, "Enviando...")
	var result := await ApiClient.resend_verification(email)
	_set_busy(false, "")
	_message.text = (
		"Se o e-mail estiver cadastrado e ainda não confirmado, um novo link foi enviado."
		if result.ok
		else result.message
	)


## Export web: lê /verify-email ou /reset-password com ?token= da URL,
## tira o token da barra de endereços e consome o link. Fora da web
## (editor/nativo) é no-op. Retorna true se havia link para consumir.
func _consume_email_link() -> bool:
	if not OS.has_feature("web"):
		return false
	var raw := str(JavaScriptBridge.eval(
		"(function(){var p=window.location.pathname;"
		+ "var t=new URLSearchParams(window.location.search).get('token')||'';"
		+ "if(t){window.history.replaceState({},'',p);}"
		+ "return p+'|'+t;})()"
	))
	var parts := raw.split("|", true, 1)
	if parts.size() != 2 or parts[1].is_empty():
		return false
	var path := parts[0]
	var token := parts[1]
	if path.ends_with("/verify-email"):
		_set_busy(true, "Confirmando e-mail...")
		var result := await ApiClient.verify_email(token)
		_set_busy(false, "")
		if result.ok:
			_message.text = "E-mail confirmado! Entre com sua senha."
		else:
			_resend.visible = true
			_message.text = "Link de confirmação inválido ou expirado. Peça um novo abaixo."
		return true
	if path.ends_with("/reset-password"):
		_mode = "reset"
		_reset_token = token
		_apply_mode()
		_message.text = (
			"Defina uma nova senha: ao menos 10 caracteres, "
			+ "com ao menos uma letra e um número."
		)
		return true
	return false


func _submit_reset() -> void:
	var password := _password.text
	if password.is_empty():
		_message.text = "Preencha a nova senha."
		return
	if password != _confirm_password.text:
		_message.text = "As senhas não conferem."
		return
	_set_busy(true, "Redefinindo senha...")
	var result := await ApiClient.confirm_password_reset(_reset_token, password)
	_set_busy(false, "")
	if result.ok:
		_mode = "login"
		_reset_token = ""
		_password.text = ""
		_confirm_password.text = ""
		_apply_mode()
		_message.text = "Senha redefinida! Entre com a nova senha."
	else:
		_message.text = result.message


func _on_forgot_pressed() -> void:
	if _busy:
		return
	var email := _email.text.strip_edges()
	if email.is_empty():
		_message.text = "Preencha o e-mail para receber o link de redefinição."
		return
	_set_busy(true, "Enviando...")
	var result := await ApiClient.request_password_reset(email)
	_set_busy(false, "")
	_message.text = (
		"Se o e-mail estiver cadastrado, um link de redefinição foi enviado."
		if result.ok
		else result.message
	)


func _set_busy(busy: bool, message: String) -> void:
	_busy = busy
	_submit.disabled = busy
	_toggle_mode.disabled = busy
	_resend.disabled = busy
	_forgot.disabled = busy
	if not message.is_empty() or not busy:
		_message.text = message


func _go_to_character() -> void:
	get_tree().change_scene_to_file("res://scenes/character.tscn")
