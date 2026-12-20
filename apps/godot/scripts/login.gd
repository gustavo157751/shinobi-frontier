extends Control
## Tela de entrada: login e registro contra a API real.
##
## Espelha o fluxo do cliente React (apps/web/src/App.tsx): o registro
## não cria sessão — a conta só entra depois de confirmar o e-mail pelo
## link; login de conta não confirmada responde 403 e oferece o reenvio
## do link. Se já houver cookie de sessão salvo, tenta restaurar com
## GET /auth/me e pula direto para a tela do personagem.

const PATHS: Array = [
	["SHADOW_BLADE", "Lâmina das Sombras"],
	["FLAME_EYE", "Olho das Chamas"],
	["WIND_DANCER", "Dançarina dos Ventos"],
	["WATER_CLAW", "Garra das Águas"],
	["STONE_FIST", "Punho de Pedra"],
]

var _mode := "login" # "login" ou "register"
var _busy := false

@onready var _email: LineEdit = %Email
@onready var _password: LineEdit = %Password
@onready var _character_name: LineEdit = %CharacterName
@onready var _path_option: OptionButton = %PathOption
@onready var _register_fields: VBoxContainer = %RegisterFields
@onready var _submit: Button = %Submit
@onready var _toggle_mode: Button = %ToggleMode
@onready var _resend: Button = %Resend
@onready var _message: Label = %Message


func _ready() -> void:
	for path in PATHS:
		_path_option.add_item(path[1])
	_submit.pressed.connect(_on_submit_pressed)
	_toggle_mode.pressed.connect(_on_toggle_mode_pressed)
	_resend.pressed.connect(_on_resend_pressed)
	_password.text_submitted.connect(func(_text: String) -> void: _on_submit_pressed())
	_apply_mode()

	if ApiClient.has_session():
		_set_busy(true, "Restaurando sessão...")
		var result := await ApiClient.me()
		if result.ok and not ApiClient.character.is_empty():
			_go_to_character()
			return
		_set_busy(false, "")


func _apply_mode() -> void:
	var registering := _mode == "register"
	_register_fields.visible = registering
	_submit.text = "Criar conta" if registering else "Entrar"
	_toggle_mode.text = (
		"Já tenho conta — entrar" if registering else "Não tenho conta — registrar"
	)


func _on_toggle_mode_pressed() -> void:
	_mode = "login" if _mode == "register" else "register"
	_resend.visible = false
	_message.text = ""
	_apply_mode()


func _on_submit_pressed() -> void:
	if _busy:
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


func _set_busy(busy: bool, message: String) -> void:
	_busy = busy
	_submit.disabled = busy
	_toggle_mode.disabled = busy
	_resend.disabled = busy
	if not message.is_empty() or not busy:
		_message.text = message


func _go_to_character() -> void:
	get_tree().change_scene_to_file("res://scenes/character.tscn")
