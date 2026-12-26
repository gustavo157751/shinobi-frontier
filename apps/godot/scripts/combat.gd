extends Control
## Tela de combate (Fase 2): confronto por turnos contra o servidor,
## que é a autoridade — dano, crítico (M23), recompensa e energia são
## decididos na API; aqui só exibimos o estado e enviamos a ação.
##
## Ao abrir, retoma a batalha ativa (GET /combat/current) se houver;
## senão oferece iniciar um treino (POST /combat/start, 10 de energia).
## Ações: golpe, técnica (25 de chakra) e guarda. O log destaca
## críticos; vitória mostra a recompensa devolvida pelo servidor.

const TECHNIQUE_CHAKRA_COST := 25

var _battle: Dictionary = {}
var _busy := false

@onready var _enemy_name: Label = %EnemyName
@onready var _enemy_hp: ProgressBar = %EnemyHp
@onready var _enemy_hp_text: Label = %EnemyHpText
@onready var _player_hp: ProgressBar = %PlayerHp
@onready var _player_hp_text: Label = %PlayerHpText
@onready var _player_chakra: ProgressBar = %PlayerChakra
@onready var _player_chakra_text: Label = %PlayerChakraText
@onready var _log: RichTextLabel = %Log
@onready var _message: Label = %Message
@onready var _start: Button = %Start
@onready var _strike: Button = %Strike
@onready var _technique: Button = %Technique
@onready var _guard: Button = %Guard
@onready var _forfeit: Button = %Forfeit
@onready var _back: Button = %Back


func _ready() -> void:
	_start.pressed.connect(_on_start_pressed)
	_strike.pressed.connect(_on_action_pressed.bind("strike"))
	_technique.pressed.connect(_on_action_pressed.bind("technique"))
	_guard.pressed.connect(_on_action_pressed.bind("guard"))
	_forfeit.pressed.connect(_on_forfeit_pressed)
	_back.pressed.connect(_on_back_pressed)
	_render()
	var result := await ApiClient.combat_current()
	if result.ok:
		var battle: Variant = result.data.get("battle")
		if battle is Dictionary and not battle.is_empty():
			_battle = battle
			_message.text = "Confronto em andamento retomado."
	_render()


func _state() -> Dictionary:
	var state: Variant = _battle.get("state", {})
	return state if state is Dictionary else {}


func _is_active() -> bool:
	return str(_battle.get("status", "")) == "ACTIVE"


func _render() -> void:
	var state := _state()
	var enemy: Dictionary = state.get("enemy", {})
	var player: Dictionary = state.get("player", {})
	var has_battle := not _battle.is_empty()

	_enemy_name.text = str(enemy.get("name", "Nenhum confronto")) \
		+ ("  (Nv. %d)" % int(enemy.get("level", 0)) if has_battle else "")
	_set_bar(_enemy_hp, _enemy_hp_text, "HP", int(enemy.get("hp", 0)), int(enemy.get("maxHp", 0)))
	_set_bar(_player_hp, _player_hp_text, "Seu HP", int(player.get("hp", 0)), int(player.get("maxHp", 0)))
	_set_bar(_player_chakra, _player_chakra_text, "Chakra", int(player.get("chakra", 0)), int(player.get("maxChakra", 0)))

	_log.clear()
	var logs: Array = state.get("logs", [])
	for entry in logs:
		if entry is Dictionary:
			var text := str(entry.get("text", ""))
			if bool(entry.get("critical", false)):
				_log.append_text("[b][color=gold]%s[/color][/b]\n" % text)
			else:
				_log.append_text("%s\n" % text)
	_log.scroll_to_line(maxi(_log.get_line_count() - 1, 0))

	var active := _is_active()
	_start.visible = not active
	_strike.disabled = _busy or not active
	_guard.disabled = _busy or not active
	_forfeit.disabled = _busy or not active
	_technique.disabled = _busy or not active \
		or int(player.get("chakra", 0)) < TECHNIQUE_CHAKRA_COST
	_start.disabled = _busy


func _set_bar(bar: ProgressBar, label: Label, title: String, value: int, maximum: int) -> void:
	bar.max_value = maxi(maximum, 1)
	bar.value = clampi(value, 0, maxi(maximum, 1))
	label.text = "%s: %d/%d" % [title, value, maximum]


func _apply_result(result: Dictionary) -> void:
	if result.ok:
		var battle: Variant = result.data.get("battle")
		if battle is Dictionary:
			_battle = battle
		var reward: Variant = result.data.get("reward")
		if reward is Dictionary and not reward.is_empty():
			_message.text = _reward_text(reward)
		elif str(_battle.get("status", "")) == "DEFEAT":
			_message.text = "Você foi derrotado. Recupere-se e tente de novo."
		elif str(_battle.get("status", "")) == "VICTORY":
			_message.text = "Vitória!"
		else:
			_message.text = ""
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
		return
	else:
		_message.text = result.message
	_render()


func _reward_text(reward: Dictionary) -> String:
	var parts: Array[String] = [
		"Vitória! +%d XP, +%d ryō" % [int(reward.get("experience", 0)), int(reward.get("gold", 0))]
	]
	var items: Array = reward.get("items", [])
	for item in items:
		if item is Dictionary:
			parts.append("+%d× %s" % [int(item.get("quantity", 0)), str(item.get("name", ""))])
	return "  ".join(parts)


func _on_start_pressed() -> void:
	if _busy:
		return
	_busy = true
	_render()
	var result := await ApiClient.combat_start()
	_busy = false
	_apply_result(result)


func _on_action_pressed(action: String) -> void:
	if _busy or not _is_active():
		return
	_busy = true
	_render()
	var result := await ApiClient.combat_action(action)
	_busy = false
	_apply_result(result)


func _on_forfeit_pressed() -> void:
	if _busy or not _is_active():
		return
	_busy = true
	_render()
	var result := await ApiClient.combat_forfeit()
	_busy = false
	_apply_result(result)


func _on_back_pressed() -> void:
	get_tree().change_scene_to_file("res://scenes/character.tscn")
