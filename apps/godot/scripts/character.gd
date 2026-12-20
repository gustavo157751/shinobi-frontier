extends Control
## Tela pós-login da Fase 0: mostra o personagem da conta (nome, caminho,
## nível, energia, ouro e atributos) a partir de ApiClient.character,
## com atualização via GET /auth/me e logout de verdade.
##
## Nas próximas fases esta tela vira o hub (presença, missões, combate).

const PATH_LABELS := {
	"SHADOW_BLADE": "Lâmina das Sombras",
	"FLAME_EYE": "Olho das Chamas",
	"WIND_DANCER": "Dançarina dos Ventos",
	"WATER_CLAW": "Garra das Águas",
	"STONE_FIST": "Punho de Pedra",
}

@onready var _title: Label = %Title
@onready var _details: Label = %Details
@onready var _message: Label = %Message
@onready var _refresh: Button = %Refresh
@onready var _logout: Button = %Logout


func _ready() -> void:
	_refresh.pressed.connect(_on_refresh_pressed)
	_logout.pressed.connect(_on_logout_pressed)
	if ApiClient.character.is_empty():
		# Chegou aqui sem personagem (sessão expirada entre cenas):
		# tenta restaurar uma vez e, se não der, volta ao login.
		var result := await ApiClient.me()
		if not result.ok or ApiClient.character.is_empty():
			get_tree().change_scene_to_file("res://scenes/login.tscn")
			return
	_render()


func _render() -> void:
	var c := ApiClient.character
	_title.text = str(c.get("name", "Personagem"))
	var path_label: String = PATH_LABELS.get(str(c.get("path", "")), str(c.get("path", "")))
	_details.text = "\n".join([
		"Caminho: %s" % path_label,
		"Nível: %d  (XP: %d)" % [int(c.get("level", 0)), int(c.get("experience", 0))],
		"Energia: %d" % int(c.get("energy", 0)),
		"Ouro: %d" % int(c.get("gold", 0)),
		"",
		"Força: %d" % int(c.get("strength", 0)),
		"Vitalidade: %d" % int(c.get("vitality", 0)),
		"Agilidade: %d" % int(c.get("agility", 0)),
		"Inteligência: %d" % int(c.get("intelligence", 0)),
	])


func _on_refresh_pressed() -> void:
	_refresh.disabled = true
	_message.text = "Atualizando..."
	var result := await ApiClient.me()
	_refresh.disabled = false
	if result.ok:
		_message.text = ""
		_render()
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		_message.text = result.message


func _on_logout_pressed() -> void:
	_logout.disabled = true
	await ApiClient.logout()
	get_tree().change_scene_to_file("res://scenes/login.tscn")
