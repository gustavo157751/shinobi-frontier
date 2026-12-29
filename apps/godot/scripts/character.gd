extends Control
## Hub do jogo (Fase 1): personagem da conta, contagem de shinobi
## online via presença HTTP (polling) e os botões dos sistemas que
## chegam nas próximas fases (missões, combate, equipe, inventário,
## forja, talentos), desabilitados até lá.
##
## Presença: join ao abrir o hub, heartbeat a cada 15s (TTL do
## servidor é 60s) renovando e lendo o contador, leave no logout.
## Se o jogo fechar sem leave, a presença expira sozinha pelo TTL.

const PATH_LABELS := {
	"SHADOW_BLADE": "Lâmina das Sombras",
	"FLAME_EYE": "Olho das Chamas",
	"WIND_DANCER": "Dançarina dos Ventos",
	"WATER_CLAW": "Garra das Águas",
	"STONE_FIST": "Punho de Pedra",
}
const HEARTBEAT_SECONDS := 15.0

@onready var _title: Label = %Title
@onready var _online: Label = %Online
@onready var _details: Label = %Details
@onready var _message: Label = %Message
@onready var _refresh: Button = %Refresh
@onready var _logout: Button = %Logout
@onready var _heartbeat_timer: Timer = %HeartbeatTimer
@onready var _combat: Button = %Combat
@onready var _missions: Button = %Missions
@onready var _team: Button = %Team
@onready var _inventory: Button = %Inventory
@onready var _forge: Button = %Forge
@onready var _talents: Button = %Talents


func _ready() -> void:
	_refresh.pressed.connect(_on_refresh_pressed)
	_logout.pressed.connect(_on_logout_pressed)
	_heartbeat_timer.timeout.connect(_on_heartbeat_timeout)
	_combat.pressed.connect(_on_combat_pressed)
	_missions.pressed.connect(_on_missions_pressed)
	_team.pressed.connect(_on_team_pressed)
	_inventory.pressed.connect(_on_inventory_pressed)
	_forge.pressed.connect(_on_forge_pressed)
	_talents.pressed.connect(_on_talents_pressed)
	if ApiClient.character.is_empty():
		# Chegou aqui sem personagem (sessão expirada entre cenas):
		# tenta restaurar uma vez e, se não der, volta ao login.
		var result := await ApiClient.me()
		if not result.ok or ApiClient.character.is_empty():
			get_tree().change_scene_to_file("res://scenes/login.tscn")
			return
	_render()
	await _join_presence()
	_heartbeat_timer.start(HEARTBEAT_SECONDS)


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


func _render_online(snapshot: Dictionary) -> void:
	var online := int(snapshot.get("online", 0))
	_online.text = "Shinobi online: %d" % online


func _join_presence() -> void:
	var result := await ApiClient.presence_join()
	if result.ok:
		_render_online(result.data)
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		_online.text = "Shinobi online: —"


func _on_heartbeat_timeout() -> void:
	var result := await ApiClient.presence_heartbeat()
	if result.ok:
		_render_online(result.data)
	elif result.status == 401:
		_heartbeat_timer.stop()
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	# Falha de rede transitória: mantém o último contador e tenta
	# de novo no próximo heartbeat; o TTL de 60s tolera a falha.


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
	_heartbeat_timer.stop()
	await ApiClient.presence_leave()
	await ApiClient.logout()
	get_tree().change_scene_to_file("res://scenes/login.tscn")



func _on_combat_pressed() -> void:
	_heartbeat_timer.stop()
	await ApiClient.presence_leave()
	get_tree().change_scene_to_file("res://scenes/combat.tscn")



func _on_missions_pressed() -> void:
	_heartbeat_timer.stop()
	await ApiClient.presence_leave()
	get_tree().change_scene_to_file("res://scenes/missions.tscn")


func _on_team_pressed() -> void:
	_heartbeat_timer.stop()
	await ApiClient.presence_leave()
	get_tree().change_scene_to_file("res://scenes/team.tscn")


func _on_inventory_pressed() -> void:
	_heartbeat_timer.stop()
	await ApiClient.presence_leave()
	get_tree().change_scene_to_file("res://scenes/inventory.tscn")


func _on_forge_pressed() -> void:
	_heartbeat_timer.stop()
	await ApiClient.presence_leave()
	get_tree().change_scene_to_file("res://scenes/forge.tscn")


func _on_talents_pressed() -> void:
	_heartbeat_timer.stop()
	await ApiClient.presence_leave()
	get_tree().change_scene_to_file("res://scenes/talents.tscn")
