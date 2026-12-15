"""Print an AUTH_USERS entry. Usage: python -m scripts.create_auth_user <id> <ROLE> "<Display Name>"
The password is read from the terminal (not echoed) so it never lands in shell history."""
import getpass
import json
import sys

from app.core.auth import ROLES, hash_password

if len(sys.argv) < 3 or sys.argv[2] not in ROLES:
    sys.exit(f"usage: python -m scripts.create_auth_user <id> <{'|'.join(ROLES)}> [display name]")
pw = getpass.getpass("Password (min 10 chars): ")
if len(pw) < 10 or pw != getpass.getpass("Repeat: "):
    sys.exit("Passwords must match and be at least 10 characters.")
print(json.dumps({"id": sys.argv[1], "name": sys.argv[3] if len(sys.argv) > 3 else sys.argv[1], "role": sys.argv[2], "password_hash": hash_password(pw)}))
print("\nAdd this object to the AUTH_USERS JSON array in backend/.env", file=sys.stderr)
